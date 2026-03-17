import axios from 'axios';
import { computeIndicators, generateSignal } from '../indicators/indicators.js';
import { isWarm, createIntervalObject, makeEnsureSymbol, normalizeCandle, snapshotOf, toNumber, runConcurrently } from '../utils/utils.js';
import { normalizeSymbol as localToExchangeSymbol, toLocalSymbol as exchangeToLocalSymbol } from './bingx.js';
import { INTERVALS, INTERVALS_MS, SOURCES, WARMUP_STATUS } from '../utils/variables.js';
import '../env.js';
import {
  BINGX_BASE_URL,
  SCAN_INTERVALS,
  MAX_CANDLES,
  MIN_CANDLES_READY,
  PRELOAD_SYMBOL_LIMIT,
  INITIAL_CANDLE_LIMIT,
  BACKGROUND_WARMUP_CONCURRENCY,
  BACKGROUND_WARMUP_DELAY_MS,
  TICKER_REFRESH_MS,
  PREMIUM_REFRESH_MS,
  CANDLE_REFRESH_MS,
  OPENAPI_QUOTE_BASE_URL
 } from './variables.js';

const marketStore = new Map();
const warmupInFlight = new Set();
let initialized = false;
let tickerTimer = null;
let premiumTimer = null;
const candleTimers = new Map();

const ensureSymbol = makeEnsureSymbol(marketStore, (symbol) => ({
  symbol,
  source: SOURCES['bingx-swap'],
  price: null,
  markPrice: null,
  dayChangePercent: null,
  volume: null,
  quoteVolume: null,
  fundingRate: null,
  nextFundingAt: null,
  candlesByInterval: createIntervalObject(INTERVALS, []),
  indicatorsByInterval: createIntervalObject(INTERVALS, null),
  signalsByInterval: createIntervalObject(INTERVALS, null),
  updatedAt: null,
  warmupStatus: WARMUP_STATUS.cold
}));

function normalizeCandleBingx(interval, raw) {
  const openTime = Number(raw?.time);
  return normalizeCandle([
    openTime,
    raw?.open,
    raw?.high,
    raw?.low,
    raw?.close,
    raw?.volume,
    openTime + INTERVALS_MS[interval] - 1   
  ]);
}

function refreshSignal(state, interval) {
  const indicators = state.indicatorsByInterval[interval];
  if (!indicators || state.price === null || state.price === undefined) return;
  state.signalsByInterval[interval] = generateSignal(state.symbol, interval, state.price, indicators);
  state.updatedAt = new Date().toISOString();
  state.warmupStatus = isWarm(state, SCAN_INTERVALS, MIN_CANDLES_READY) ? WARMUP_STATUS.ready : WARMUP_STATUS.warming;
}

function recalculateInterval(state, interval) {
  const candles = state.candlesByInterval[interval];
  if (!candles || candles.length < MIN_CANDLES_READY) return;
  const indicators = computeIndicators(candles);
  state.indicatorsByInterval[interval] = indicators;
  refreshSignal(state, interval);
}

function applyTickerRows(rows) {
  for (const row of rows) {
    const symbol = exchangeToLocalSymbol(row?.symbol);
    const state = marketStore.get(symbol);
    if (!state) continue;
    state.price = toNumber(row?.lastPrice);
    state.dayChangePercent = toNumber(row?.priceChangePercent);
    state.volume = toNumber(row?.volume);
    state.quoteVolume = toNumber(row?.quoteVolume);
    state.updatedAt = new Date().toISOString();
    for (const interval of INTERVALS) refreshSignal(state, interval);
  }
}

function applyPremiumRows(rows) {
  for (const row of rows) {
    const symbol = exchangeToLocalSymbol(row?.symbol);
    const state = marketStore.get(symbol);
    if (!state) continue;
    state.markPrice = toNumber(row?.markPrice);
    state.fundingRate = toNumber(row?.lastFundingRate);
    state.nextFundingAt = row?.nextFundingTime ? new Date(Number(row.nextFundingTime)).toISOString() : null;
    state.updatedAt = new Date().toISOString();
  }
}

async function fetchBulkTickers() {
  const response = await axios.get(`${BINGX_BASE_URL}${OPENAPI_QUOTE_BASE_URL}/ticker`, { timeout: 12000 });
  const rows = Array.isArray(response?.data?.data) ? response.data.data : [];
  applyTickerRows(rows);
}

async function fetchBulkPremium() {
  const response = await axios.get(`${BINGX_BASE_URL}${OPENAPI_QUOTE_BASE_URL}/premiumIndex`, { timeout: 12000 });
  const rows = Array.isArray(response?.data?.data) ? response.data.data : [];
  applyPremiumRows(rows);
}

async function fetchCandles(symbol, interval, limit = INITIAL_CANDLE_LIMIT) {
  const response = await axios.get(`${BINGX_BASE_URL}/openApi/swap/v3/quote/klines`, {
    params: {
      symbol: localToExchangeSymbol(symbol),
      interval,
      limit
    },
    timeout: 12000
  });

  const rows = Array.isArray(response?.data?.data) ? response.data.data : [];
  const candles = rows
    .map((row) => normalizeCandleBingx(interval, row))
    .filter((row) => Number.isFinite(row.openTime))
    .sort((a, b) => a.openTime - b.openTime)
    .slice(-MAX_CANDLES);

  const state = ensureSymbol(symbol);
  state.candlesByInterval[interval] = candles;
  if (state.price === null || state.price === undefined) {
    state.price = candles.at(-1)?.close ?? state.price;
  }
  recalculateInterval(state, interval);
}


async function warmupSymbolIntervals(symbol, intervals) {
  const upper = String(symbol || '').trim().toUpperCase();
  if (!upper) return;
  if (warmupInFlight.has(upper)) return;
  warmupInFlight.add(upper);
  const state = ensureSymbol(upper);
  state.warmupStatus = WARMUP_STATUS.warming;
  try {
    await Promise.all(intervals.map((interval) => fetchCandles(upper, interval)));
    state.warmupStatus = isWarm(state, SCAN_INTERVALS, MIN_CANDLES_READY) ? WARMUP_STATUS.ready : WARMUP_STATUS.warming;
  } catch (error) {
    state.warmupStatus = WARMUP_STATUS.cold;
    const reason = error?.response?.data?.msg || error.message;
    console.warn(`[bingx-demo] warmup failed ${upper}: ${reason}`);
  } finally {
    warmupInFlight.delete(upper);
  }
}

async function preloadSymbols(symbols) {
  const preloadList = symbols.slice(0, PRELOAD_SYMBOL_LIMIT);
  await runConcurrently(preloadList, BACKGROUND_WARMUP_CONCURRENCY, async (symbol) => {
    await warmupSymbolIntervals(symbol, SCAN_INTERVALS);
  });
}

function startBackgroundWarmup(symbols) {
  const queue = symbols.slice(PRELOAD_SYMBOL_LIMIT);
  runConcurrently(queue, BACKGROUND_WARMUP_CONCURRENCY, async (symbol) => {
    await warmupSymbolIntervals(symbol, SCAN_INTERVALS);
    if (BACKGROUND_WARMUP_DELAY_MS) {
      await new Promise((resolve) => setTimeout(resolve, BACKGROUND_WARMUP_DELAY_MS));
    }
  }).catch(() => {});
}

async function refreshWarmSymbols(interval) {
  const symbols = Array.from(marketStore.values())
    .filter((state) => (state.candlesByInterval[interval] || []).length >= MIN_CANDLES_READY)
    .map((state) => state.symbol);

  if (!symbols.length) return;

  await runConcurrently(symbols, BACKGROUND_WARMUP_CONCURRENCY, async (symbol) => {
    await fetchCandles(symbol, interval, Math.min(MAX_CANDLES, MIN_CANDLES_READY + 10));
    if (BACKGROUND_WARMUP_DELAY_MS) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(BACKGROUND_WARMUP_DELAY_MS, 50)));
    }
  });
}

export async function initializeBingxDemoMarket(symbols) {
  const unique = Array.from(new Set(symbols.map((symbol) => String(symbol || '').trim().toUpperCase()).filter(Boolean)));
  unique.forEach((symbol) => ensureSymbol(symbol));

  await fetchBulkTickers().catch((error) => {
    console.warn('[bingx-demo] initial ticker fetch failed:', error.message);
  });
  await fetchBulkPremium().catch((error) => {
    console.warn('[bingx-demo] initial premium fetch failed:', error.message);
  });
  await preloadSymbols(unique);
  startBackgroundWarmup(unique);

  if (!initialized) {
    initialized = true;
    tickerTimer = setInterval(() => {
      void fetchBulkTickers().catch((error) => {
        console.warn('[bingx-demo] ticker refresh failed:', error.message);
      });
    }, TICKER_REFRESH_MS);

    premiumTimer = setInterval(() => {
      void fetchBulkPremium().catch((error) => {
        console.warn('[bingx-demo] premium refresh failed:', error.message);
      });
    }, PREMIUM_REFRESH_MS);

    for (const interval of Array.from(new Set([...SCAN_INTERVALS, '15m', '1h']))) {
      const timer = setInterval(() => {
        void refreshWarmSymbols(interval).catch((error) => {
          console.warn(`[bingx-demo] ${interval} refresh failed:`, error.message);
        });
      }, CANDLE_REFRESH_MS[interval] || CANDLE_REFRESH_MS['4h']);
      candleTimers.set(interval, timer);
    }
  }
}

export async function warmupBingxDemoSymbol(symbol) {
  await warmupSymbolIntervals(symbol, INTERVALS);
  const state = marketStore.get(String(symbol || '').trim().toUpperCase());
  return state ? snapshotOf(state, { includeCandles: true }) : null;
}

export function getAllBingxDemoMarketSnapshots(options = {}) {
  return Array.from(marketStore.values()).map((state) => snapshotOf(state, options));
}

export function getBingxDemoMarketSymbolSnapshot(symbol, options = {}) {
  const state = marketStore.get(String(symbol || '').trim().toUpperCase());
  return state ? snapshotOf(state, options) : null;
}
