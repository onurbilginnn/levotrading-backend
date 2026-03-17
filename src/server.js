import './env.js';
import cors from 'cors';
import express from 'express';
import http from 'http';
import axios from 'axios';
import {
  getAllMarketSnapshots,
  getSymbolSnapshot,
  initializeMarket,
  warmupSymbol
} from './binance/binance.js';
import {
  getAllBingxDemoMarketSnapshots,
  getBingxDemoMarketSymbolSnapshot,
  initializeBingxDemoMarket,
  warmupBingxDemoSymbol
} from './bingx/bingxDemoMarket.js';
import { getBingxContracts, getBingxMetrics, getBingxSymbols } from './bingx/bingx.js';
import {
  closeDemoPosition,
  getDemoMarketSymbolSnapshot,
  getDemoState,
  processDemoTrading,
  resetDemoState
} from './demo.js';
import { runDemoTrial } from './trials.js';
import { getLlmStatus } from './llm.js';
import { getTelegramStatus, sendTelegramTestMessage } from './telegram.js';

const app = express();
const server = http.createServer(app);

const PORT = Number(process.env.PORT || 4000);
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || 'http://localhost:5188';
const DEMO_MARKET_PROVIDER = String(process.env.DEMO_MARKET_PROVIDER || 'binance').trim().toLowerCase();
const BINANCE_MARKET_PROVIDER_ID = 'binance-futures';
const BINANCE_MARKET_PROVIDER_LABEL = 'Binance Futures';
const BINGX_MARKET_PROVIDER_ID = 'bingx-local-demo';
const BINGX_MARKET_PROVIDER_LABEL = 'BingX Local Demo';
const USE_ALL_FUTURES_USDT =
  String(process.env.USE_ALL_FUTURES_USDT || 'true').toLowerCase() === 'true';
const MAX_RUNTIME_SYMBOLS = Math.max(10, Number(process.env.MAX_RUNTIME_SYMBOLS || 220));
const BROADCAST_INTERVAL_MS = Number(process.env.BROADCAST_INTERVAL_MS || 2500);
const DEFAULT_SYMBOLS = (
  process.env.DEFAULT_SYMBOLS ||
  'TAOUSDT,ZROUSDT,FILUSDT,DOGEUSDT,ALLOUSDT,GRTUSDT,TRUTHUSDT,YGGUSDT,ACUUSDT,AGTUSDT,ETCUSDT,STGUSDT,INJUSDT,CTSIUSDT,ENSOUSDT,BTCUSDT,ETHUSDT,SOLUSDT'
)
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
let runtimeSymbols = [...DEFAULT_SYMBOLS];
let bingxSymbols = [];

function withMarketProvider(snapshot, marketProviderId, marketProviderLabel) {
  if (!snapshot) return null;
  return {
    ...snapshot,
    marketProviderId,
    marketProviderLabel
  };
}

function buildMarketSnapshots(options = {}, binanceSnapshots = null) {
  const binance = (Array.isArray(binanceSnapshots) ? binanceSnapshots : getAllMarketSnapshots(options)).map((snapshot) =>
    withMarketProvider(snapshot, BINANCE_MARKET_PROVIDER_ID, BINANCE_MARKET_PROVIDER_LABEL)
  );
  if (DEMO_MARKET_PROVIDER === 'binance') return binance;

  const bingx = getAllBingxDemoMarketSnapshots(options).map((snapshot) =>
    withMarketProvider(snapshot, BINGX_MARKET_PROVIDER_ID, BINGX_MARKET_PROVIDER_LABEL)
  );
  if (DEMO_MARKET_PROVIDER === 'bingx') return bingx;

  const merged = new Map(binance.map((snapshot) => [snapshot.symbol, snapshot]));
  for (const snapshot of bingx) {
    if (!merged.has(snapshot.symbol)) merged.set(snapshot.symbol, snapshot);
  }
  return Array.from(merged.values());
}

async function resolveMarketSymbolSnapshot(symbol, options = {}) {
  let snapshot = getSymbolSnapshot(symbol, options);
  if (snapshot) {
    if (snapshot.warmupStatus !== 'ready') {
      snapshot = await warmupSymbol(symbol);
    }
    return withMarketProvider(snapshot, BINANCE_MARKET_PROVIDER_ID, BINANCE_MARKET_PROVIDER_LABEL);
  }

  if (DEMO_MARKET_PROVIDER === 'binance') return null;

  snapshot = getBingxDemoMarketSymbolSnapshot(symbol, options);
  if (!snapshot || snapshot.warmupStatus !== 'ready') {
    snapshot = await warmupBingxDemoSymbol(symbol);
  }
  return snapshot
    ? withMarketProvider(snapshot, BINGX_MARKET_PROVIDER_ID, BINGX_MARKET_PROVIDER_LABEL)
    : null;
}

function buildMergedSymbols() {
  const merged = new Set(runtimeSymbols);
  for (const symbol of bingxSymbols) merged.add(symbol);
  return [...runtimeSymbols, ...bingxSymbols.filter((symbol) => !runtimeSymbols.includes(symbol))];
}

async function fetchAllUsdtFuturesSymbols() {
  const response = await axios.get('https://fapi.binance.com/fapi/v1/exchangeInfo', {
    timeout: 15000
  });
  return response.data.symbols
    .filter(
      (s) =>
        s.status === 'TRADING' &&
        s.quoteAsset === 'USDT' &&
        (s.contractType === 'PERPETUAL' || s.contractType === 'CURRENT_QUARTER' || s.contractType === 'NEXT_QUARTER')
    )
    .map((s) => s.symbol)
    .sort();
}

app.use(cors({ origin: ALLOWED_ORIGIN }));
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, now: new Date().toISOString() });
});

app.get('/api/symbols', (_req, res) => {
  res.json({
    symbols: buildMergedSymbols(),
    binanceSymbols: runtimeSymbols,
    bingxSymbols,
    counts: {
      binance: runtimeSymbols.length,
      bingx: bingxSymbols.length,
      merged: buildMergedSymbols().length
    }
  });
});

app.get('/api/market', (_req, res) => {
  res.json({ data: buildMarketSnapshots({ includeCandles: false }) });
});

app.get('/api/market/:symbol', async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  try {
    const snapshot = await resolveMarketSymbolSnapshot(symbol, { includeCandles: true });
    if (!snapshot) return res.status(404).json({ error: 'Unknown symbol' });
    return res.json({ data: snapshot });
  } catch (error) {
    return res.status(400).json({ error: `Warmup failed for ${symbol}: ${error.message}` });
  }
});

app.get('/api/providers/bingx/symbols', async (_req, res) => {
  try {
    const contracts = await getBingxContracts();
    return res.json({
      data: {
        symbols: bingxSymbols.length ? bingxSymbols : contracts.map((row) => row.localSymbol),
        contracts
      }
    });
  } catch (error) {
    return res.status(400).json({ error: error.message || 'BingX symbols unavailable' });
  }
});

app.get('/api/providers/bingx/:symbol', async (req, res) => {
  const symbol = String(req.params.symbol || '').toUpperCase();
  try {
    const data = await getBingxMetrics(symbol);
    return res.json({ data });
  } catch (error) {
    return res.status(400).json({ error: error.message || `BingX metrics unavailable for ${symbol}` });
  }
});

app.get('/api/demo', (_req, res) => {
  res.json({ data: getDemoState() });
});

app.post('/api/demo/reset', (_req, res) => {
  res.json({ data: resetDemoState() });
});

app.post('/api/demo/close/:symbol', async (req, res) => {
  const symbol = String(req.params.symbol || '').toUpperCase();
  const openPosition = getDemoState().openPositions.find((position) => position.symbol === symbol);
  const useBingxPrice =
    openPosition?.marketProviderId === BINGX_MARKET_PROVIDER_ID ||
    (DEMO_MARKET_PROVIDER === 'bingx' && openPosition);
  const snapshot = useBingxPrice
    ? getDemoMarketSymbolSnapshot(symbol)
    : getSymbolSnapshot(symbol, { includeCandles: false });
  const markPrice = Number(snapshot?.price || 0) || null;
  const data = await closeDemoPosition(symbol, markPrice, 'manualClose');
  if (!data) return res.status(404).json({ error: `Open position not found for ${symbol}` });
  return res.json({ data });
});

app.get('/api/llm/health', (_req, res) => {
  res.json({ data: getLlmStatus() });
});

app.get('/api/telegram/health', (_req, res) => {
  res.json({ data: getTelegramStatus() });
});

app.post('/api/telegram/test', async (_req, res) => {
  const ok = await sendTelegramTestMessage('Neon Trade Desk test message');
  if (!ok) return res.status(400).json({ error: 'Telegram test failed', data: getTelegramStatus() });
  return res.json({ ok: true, data: getTelegramStatus() });
});

app.get('/api/trials/:symbol', async (req, res) => {
  const symbol = req.params.symbol.toUpperCase();
  const timeframe = String(req.query.timeframe || '1h');
  const candles = Math.min(1000, Math.max(220, Number(req.query.candles || 500)));
  const lookahead = Math.min(24, Math.max(2, Number(req.query.lookahead || 8)));
  const llmMode = String(req.query.llm || 'false').toLowerCase() === 'true';

  try {
    const data = await runDemoTrial({ symbol, timeframe, candles, lookahead, llmMode });
    res.json({ data });
  } catch (error) {
    const reason = error?.response?.data?.msg || error.message;
    res.status(400).json({ error: `Trial failed: ${reason}` });
  }
});

const sseClients = new Set();

app.get('/api/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));

  // Send initial snapshot on connect
  const binanceSnapshots = getAllMarketSnapshots({ includeCandles: false });
  processDemoTrading(binanceSnapshots)
    .then(() => {
      const snapshots = buildMarketSnapshots({ includeCandles: false }, binanceSnapshots);
      const payload = JSON.stringify({ type: 'market:bootstrap', data: snapshots, demo: getDemoState(), llm: getLlmStatus() });
      res.write(`data: ${payload}\n\n`);
    })
    .catch(() => {});
});

async function broadcastSnapshot() {
  try {
    if (sseClients.size === 0) return;
    const binanceSnapshots = getAllMarketSnapshots({ includeCandles: false });
    await processDemoTrading(binanceSnapshots);
    const snapshots = buildMarketSnapshots({ includeCandles: false }, binanceSnapshots);

    const payload = `data: ${JSON.stringify({ type: 'market:update', data: snapshots, demo: getDemoState(), llm: getLlmStatus() })}\n\n`;

    sseClients.forEach((client) => client.write(payload));
  } catch (error) {
    console.error('[server] broadcast error:', error.message);
  }
}

server.listen(PORT, async () => {
  try {
    if (USE_ALL_FUTURES_USDT) {
      try {
        runtimeSymbols = (await fetchAllUsdtFuturesSymbols()).slice(0, MAX_RUNTIME_SYMBOLS);
        console.log(`[server] loaded ${runtimeSymbols.length} USDT futures symbols`);
      } catch (error) {
        runtimeSymbols = [...DEFAULT_SYMBOLS];
        console.warn('[server] failed to fetch all USDT futures symbols, using DEFAULT_SYMBOLS');
      }
    }

    try {
      bingxSymbols = await getBingxSymbols();
      console.log(`[server] loaded ${bingxSymbols.length} BingX USDT contracts`);
    } catch (error) {
      bingxSymbols = [];
      console.warn('[server] failed to fetch BingX USDT contracts');
    }

    if (DEMO_MARKET_PROVIDER === 'bingx' || DEMO_MARKET_PROVIDER === 'hybrid') {
      try {
        await initializeBingxDemoMarket(bingxSymbols);
        console.log(`[server] initialized BingX local demo market (${bingxSymbols.length} symbols)`);
      } catch (error) {
        console.warn('[server] failed to initialize BingX demo market:', error.message);
      }
    }

    await initializeMarket(runtimeSymbols);
    setInterval(broadcastSnapshot, BROADCAST_INTERVAL_MS);
    console.log(`Backend ready at http://localhost:${PORT}`);
  } catch (error) {
    console.error('Failed to initialize backend:', error.message);
    process.exit(1);
  }
});
