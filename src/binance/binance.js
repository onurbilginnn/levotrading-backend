import axios from 'axios';
import { WebSocket } from 'ws';
import { toNumber, normalizeCandle, createIntervalObject, isWarm, makeEnsureSymbol, snapshotOf, runConcurrently } from '../utils/utils.js';
import { INTERVALS, SOURCES, WARMUP_STATUS } from '../utils/variables.js';
import { computeIndicators, generateSignal } from '../indicators/indicators.js';
import { buildLlmExplanation, isLlmEnabled } from '../llm.js';
import '../env.js';
import {
  FUTURES_REST,
  FUTURES_STREAM,
  MAX_CANDLES,
  MIN_CANDLES_READY,
  PRELOAD_SYMBOL_LIMIT,
  INITIAL_CANDLE_LIMIT,
  STREAMS_PER_CONNECTION,
  BACKGROUND_WARMUP_ENABLED,
  BACKGROUND_WARMUP_CONCURRENCY,
  BACKGROUND_WARMUP_DELAY_MS,
  LLM_MIN_INTERVAL_MS,
  LLM_EXPLANATION_ENABLED
} from './variables.js';

const marketStore = new Map();
const wsClients = [];

const llmState = {
  inFlight: new Set(),
  lastRunAt: new Map()
};
const warmupInFlight = new Set();
let backgroundWarmupStarted = false;

const ensureSymbol = makeEnsureSymbol(marketStore, (symbol) => ({
  symbol,
  source: SOURCES.futures,
  price: null,
  dayChangePercent: null,
  volume: null,
  quoteVolume: null,
  candlesByInterval: createIntervalObject(INTERVALS, []),
  indicatorsByInterval: createIntervalObject(INTERVALS, null),
  signalsByInterval: createIntervalObject(INTERVALS, null),
  updatedAt: null,
  warmupStatus: WARMUP_STATUS.cold
}));

async function fetchInitialCandles(symbol, interval, limit = INITIAL_CANDLE_LIMIT) {
  const response = await axios.get(`${FUTURES_REST}/fapi/v1/klines`, {
    params: { symbol, interval, limit },
    timeout: 12000
  });

  const candles = response.data.map(normalizeCandle).slice(-MAX_CANDLES);
  const state = ensureSymbol(symbol);
  state.candlesByInterval[interval] = candles;
  state.price = candles.at(-1)?.close ?? state.price;
  recalculate(state, interval);
}

function recalculate(state, interval) {
  const candles = state.candlesByInterval[interval];
  if (!candles || candles.length < MIN_CANDLES_READY) return;

  const signalPrice = state.price ?? candles.at(-1)?.close;
  if (signalPrice === null || signalPrice === undefined) return;

  const indicators = computeIndicators(candles);
  state.indicatorsByInterval[interval] = indicators;
  state.signalsByInterval[interval] = generateSignal(state.symbol, interval, signalPrice, indicators);
  state.updatedAt = new Date().toISOString();
  state.warmupStatus = isWarm(state, INTERVALS, MIN_CANDLES_READY) ? WARMUP_STATUS.ready : WARMUP_STATUS.warming;
  void maybeAttachLlmReason(state, interval, signalPrice);
}

function upsertCandle(symbol, interval, kline) {
  const state = ensureSymbol(symbol);
  const candle = normalizeCandle([kline.t, kline.o, kline.h, kline.l, kline.c, kline.v, kline.T]);
  const target = state.candlesByInterval[interval];
  const last = target.at(-1);

  if (!last || last.openTime !== candle.openTime) {
    target.push(candle);
    if (target.length > MAX_CANDLES) target.shift();
  } else {
    target[target.length - 1] = candle;
  }

  if (interval === INTERVALS[0]) state.price = candle.close;
  recalculate(state, interval);
}

function upsertTicker(symbol, data) {
  const state = ensureSymbol(symbol);
  const lastPrice = toNumber(data.c);
  const openPrice = toNumber(data.o);
  const pctFromPayload = toNumber(data.P);
  const fallbackPct = openPrice ? ((lastPrice - openPrice) / openPrice) * 100 : null;

  state.price = lastPrice;
  state.dayChangePercent = Number.isFinite(pctFromPayload) ? pctFromPayload : fallbackPct;
  state.volume = toNumber(data.v);
  state.quoteVolume = toNumber(data.q);
  INTERVALS.forEach((interval) => recalculate(state, interval));
}

function chunkSymbols(symbols, perChunk) {
  const out = [];
  for (let i = 0; i < symbols.length; i += perChunk) {
    out.push(symbols.slice(i, i + perChunk));
  }
  return out;
}

function clearConnections() {
  while (wsClients.length) {
    const ws = wsClients.pop();
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
}

function connectSingleChunk(symbolChunk) {
  if (!symbolChunk.length) return;

  const streams = symbolChunk
    .map((s) => s.toLowerCase())
    .flatMap((s) => [`${s}@miniTicker`, ...INTERVALS.map((i) => `${s}@kline_${i}`)])
    .join('/');

  const ws = new WebSocket(`${FUTURES_STREAM}${streams}`);
  wsClients.push(ws);

  ws.on('open', () => {
    console.log(`[binance] stream chunk connected (${symbolChunk.length} symbols)`);
  });

  ws.on('message', (raw) => {
    try {
      const payload = JSON.parse(raw.toString());
      const stream = String(payload.stream || '').toLowerCase();
      const data = payload.data;
      if (!stream || !data) return;
      if (stream.endsWith('@miniticker')) upsertTicker(data.s, data);
      else {
       INTERVALS.forEach(interval => {
        if(stream.endsWith(`@kline_${interval}`)) upsertCandle(data.s, interval, data.k)});
      }
    } catch (error) {
      console.error('[binance] parse error:', error.message);
    }
  });

  ws.on('close', () => {
    console.warn('[binance] stream chunk closed; reconnecting in 3s');
    setTimeout(() => connectSingleChunk(symbolChunk), 3000);
  });

  ws.on('error', (error) => {
    console.error('[binance] stream chunk error:', error.message);
    ws.close();
  });
}

function connectStream(symbols) {
  clearConnections();
  if (!symbols.length) return;

  const streamsPerSymbol = 1 + INTERVALS.length;
  const symbolsPerChunk = Math.max(1, Math.floor(STREAMS_PER_CONNECTION / streamsPerSymbol));
  const chunks = chunkSymbols(symbols, symbolsPerChunk);
  chunks.forEach((chunk) => connectSingleChunk(chunk));
}

async function maybeAttachLlmReason(state, interval, price) {
  if (!LLM_EXPLANATION_ENABLED) return;
  if (!isLlmEnabled()) return;

  const key = `${state.symbol}:${interval}`;
  if (llmState.inFlight.has(key)) return;

  const last = llmState.lastRunAt.get(key) || 0;
  if (Date.now() - last < LLM_MIN_INTERVAL_MS) return;

  const signal = state.signalsByInterval[interval];
  const indicators = state.indicatorsByInterval[interval];
  if (!signal || !indicators) return;

  llmState.inFlight.add(key);
  llmState.lastRunAt.set(key, Date.now());

  try {
    const text = await buildLlmExplanation({
      symbol: state.symbol,
      timeframe: interval,
      price,
      signal,
      indicators
    });

    if (text && state.signalsByInterval[interval]) {
      state.signalsByInterval[interval] = {
        ...state.signalsByInterval[interval],
        llmReason: text
      };
    }
  } finally {
    llmState.inFlight.delete(key);
  }
}
async function preloadSymbols(symbols) {
  const preloadList = symbols.slice(0, PRELOAD_SYMBOL_LIMIT);

  for (const symbol of preloadList) {
    const state = ensureSymbol(symbol);
    state.warmupStatus = WARMUP_STATUS.warming;

    try {
      await Promise.all(INTERVALS.map((interval) => fetchInitialCandles(symbol, interval)));
      state.warmupStatus = WARMUP_STATUS.ready;
    } catch (error) {
      state.warmupStatus = WARMUP_STATUS.cold;
      const reason = error?.response?.data?.msg || error.message;
      console.warn(`[binance] preload failed ${symbol}: ${reason}`);
    }
  }
}

async function warmupOneSymbol(symbol) {
  if (warmupInFlight.has(symbol)) return;
  const state = ensureSymbol(symbol);
  if (isWarm(state, INTERVALS, MIN_CANDLES_READY)) return;
  warmupInFlight.add(symbol);
  state.warmupStatus = WARMUP_STATUS.warming;
  try {
    await Promise.all(INTERVALS.map((interval) => fetchInitialCandles(symbol, interval)));
    state.warmupStatus = WARMUP_STATUS.ready;
  } catch (_error) {
    state.warmupStatus = WARMUP_STATUS.cold;
  } finally {
    warmupInFlight.delete(symbol);
  }
}

function startBackgroundWarmup(symbols) {
  if (!BACKGROUND_WARMUP_ENABLED || backgroundWarmupStarted) return;
  backgroundWarmupStarted = true;

  runConcurrently(symbols, BACKGROUND_WARMUP_CONCURRENCY, async (symbol) => {
    await warmupOneSymbol(symbol);
    if (BACKGROUND_WARMUP_DELAY_MS) {
      await new Promise((resolve) => setTimeout(resolve, BACKGROUND_WARMUP_DELAY_MS));
    }
  }).catch(() => {});
}

export async function warmupSymbol(symbol) {
  const upper = symbol.toUpperCase();
  const state = ensureSymbol(upper);
  if (isWarm(state, INTERVALS, MIN_CANDLES_READY)) return snapshotOf(state, { includeCandles: true });

  state.warmupStatus = WARMUP_STATUS.warming;
  try {
    await Promise.all(INTERVALS.map((interval) => fetchInitialCandles(upper, interval)));
    state.warmupStatus = WARMUP_STATUS.ready;
  } catch (error) {
    state.warmupStatus = WARMUP_STATUS.cold;
    const reason = error?.response?.data?.msg || error.message;
    throw new Error(reason);
  }

  return snapshotOf(state, { includeCandles: true });
}

export async function initializeMarket(symbols) {
  const unique = Array.from(new Set(symbols.map((s) => s.toUpperCase())));
  unique.forEach((symbol) => ensureSymbol(symbol));

  connectStream(unique);
  await preloadSymbols(unique);
  startBackgroundWarmup(unique);
}

export function getAllMarketSnapshots(options = {}) {
  return Array.from(marketStore.values()).map((state) => snapshotOf(state, options));
}

export function getSymbolSnapshot(symbol, options = {}) {
  const state = marketStore.get(symbol.toUpperCase());
  return state ? snapshotOf(state, options) : null;
}
