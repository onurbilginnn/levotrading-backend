import axios from 'axios';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKET_REGIME, RECOMMENDATION } from './utils/variables.js';
import {
  executeEntryOrder,
  executeReduceOnlyExit,
  getExecutionProviderLabel,
  getExecutionStatus,
  isExecutionEnabled
} from './execution.js';
import {
  getAllBingxDemoMarketSnapshots,
  getBingxDemoMarketSymbolSnapshot
} from './bingx/bingxDemoMarket.js';
import { decideLiveEntry, decideLiveTimeframe, isLlmEnabled } from './llm.js';
import {
  notifyPendingCreated,
  notifyPositionClosed,
  notifyPositionOpened,
  notifyProcessSummary
} from './telegram.js';
import './env.js';

const STARTING_BALANCE = Number(process.env.DEMO_STARTING_BALANCE || 10000);
const MARGIN_PER_TRADE = Number(process.env.DEMO_MARGIN_PER_TRADE || 500);
const LEVERAGE = Number(process.env.DEMO_LEVERAGE || 5);
const MIN_CONFIDENCE = Number(process.env.DEMO_MIN_CONFIDENCE || 62);
const DEMO_TIMEFRAME_OPTIONS = (process.env.DEMO_TIMEFRAME_OPTIONS || '1h,4h')
  .split(',')
  .map((v) => v.trim())
  .filter(Boolean);
const DEMO_MAX_OPEN_POSITIONS = Number(process.env.DEMO_MAX_OPEN_POSITIONS || 3);
const DEMO_COOLDOWN_MINUTES = Number(process.env.DEMO_COOLDOWN_MINUTES || 240);
const DEMO_USE_LLM_ENTRY = String(process.env.DEMO_USE_LLM_ENTRY || 'true').toLowerCase() === 'true';
const DEMO_USE_LLM_TIMEFRAME =
  String(process.env.DEMO_USE_LLM_TIMEFRAME || 'true').toLowerCase() === 'true';
const DEMO_LLM_MAX_DECISIONS_PER_CYCLE = Number(process.env.DEMO_LLM_MAX_DECISIONS_PER_CYCLE || 3);
const DEMO_MIN_SCORE_DELTA = Number(process.env.DEMO_MIN_SCORE_DELTA || 5);
const DEMO_MIN_RR_TP1 = Number(process.env.DEMO_MIN_RR_TP1 || 1.45);
const DEMO_USE_PENDING_LIMIT = String(process.env.DEMO_USE_PENDING_LIMIT || 'true').toLowerCase() === 'true';
const DEMO_PENDING_NEAR_ENTRY_PCT = Number(process.env.DEMO_PENDING_NEAR_ENTRY_PCT || 0.25);
const DEMO_PENDING_MARKET_FALLBACK_MINUTES = Math.max(
  0,
  Number(process.env.DEMO_PENDING_MARKET_FALLBACK_MINUTES || 180)
);
const DEMO_IDLE_MARKET_ENTRY_MINUTES = Math.max(
  0,
  Number(process.env.DEMO_IDLE_MARKET_ENTRY_MINUTES || 180)
);
const DEMO_MIN_QUOTE_VOLUME_USDT = Number(process.env.DEMO_MIN_QUOTE_VOLUME_USDT || 8000000);
const DEMO_MIN_QUOTE_VOLUME_USDT_BINGX = Number(
  process.env.DEMO_MIN_QUOTE_VOLUME_USDT_BINGX ||
    Math.min(DEMO_MIN_QUOTE_VOLUME_USDT, 5000000)
);
const DEMO_REQUIRE_MTF_CONFLUENCE =
  String(process.env.DEMO_REQUIRE_MTF_CONFLUENCE || 'true').toLowerCase() === 'true';
const DEMO_MTF_MIN_CONFIDENCE = Number(process.env.DEMO_MTF_MIN_CONFIDENCE || 60);
const DEMO_FORCE_LIMIT_ENTRY = String(process.env.DEMO_FORCE_LIMIT_ENTRY || 'true').toLowerCase() === 'true';
const DEMO_AUTO_PRUNE_OPEN_POSITIONS =
  String(process.env.DEMO_AUTO_PRUNE_OPEN_POSITIONS || 'true').toLowerCase() === 'true';
const DEMO_RISK_PAUSE_ENABLED = String(process.env.DEMO_RISK_PAUSE_ENABLED || 'true').toLowerCase() === 'true';
const DEMO_RISK_LOOKBACK_TRADES = Number(process.env.DEMO_RISK_LOOKBACK_TRADES || 20);
const DEMO_RISK_LOOKBACK_MIN_TRADES = Number(process.env.DEMO_RISK_LOOKBACK_MIN_TRADES || 12);
const DEMO_RISK_MIN_WIN_RATE = Number(process.env.DEMO_RISK_MIN_WIN_RATE || 58);
const DEMO_RISK_PAUSE_MINUTES = Number(process.env.DEMO_RISK_PAUSE_MINUTES || 180);
const DEMO_RISK_CONSECUTIVE_STOP_LOSSES = Math.max(
  2,
  Number(process.env.DEMO_RISK_CONSECUTIVE_STOP_LOSSES || 4)
);
const DEMO_IDLE_RISK_RESET_MINUTES = Math.max(
  5,
  Number(process.env.DEMO_IDLE_RISK_RESET_MINUTES || 90)
);
const DEMO_MAX_ENTRY_RISK_PCT = Math.max(
  0.5,
  Number(process.env.DEMO_MAX_ENTRY_RISK_PCT || 2.6)
);
const DEMO_EXECUTION_FEE_RATE = Math.max(
  0,
  Number(process.env.DEMO_EXECUTION_FEE_RATE || 0.0005)
);
const DEMO_FUNDING_REFRESH_MS = Math.max(
  60000,
  Number(process.env.DEMO_FUNDING_REFRESH_MS || 300000)
);
const DEMO_MARKET_PROVIDER = String(process.env.DEMO_MARKET_PROVIDER || 'binance').trim().toLowerCase();
const BINANCE_MARKET_PROVIDER_ID = 'binance-futures';
const BINANCE_MARKET_PROVIDER_LABEL = 'Binance Futures';
const BINGX_MARKET_PROVIDER_ID = 'bingx-local-demo';
const BINGX_MARKET_PROVIDER_LABEL = 'BingX Local Demo';
const HYBRID_MARKET_PROVIDER_ID = 'hybrid-local-demo';
const HYBRID_MARKET_PROVIDER_LABEL = 'Binance + BingX Local Demo';
const MARKET_PROVIDER_ID =
  DEMO_MARKET_PROVIDER === 'bingx'
    ? BINGX_MARKET_PROVIDER_ID
    : DEMO_MARKET_PROVIDER === 'hybrid'
      ? HYBRID_MARKET_PROVIDER_ID
      : BINANCE_MARKET_PROVIDER_ID;
const MARKET_PROVIDER_LABEL =
  DEMO_MARKET_PROVIDER === 'bingx'
    ? BINGX_MARKET_PROVIDER_LABEL
    : DEMO_MARKET_PROVIDER === 'hybrid'
      ? HYBRID_MARKET_PROVIDER_LABEL
      : BINANCE_MARKET_PROVIDER_LABEL;
const FUNDING_RATE_LABEL =
  DEMO_MARKET_PROVIDER === 'bingx'
    ? 'BingX funding rate'
    : DEMO_MARKET_PROVIDER === 'hybrid'
      ? 'Binance/BingX funding rate'
      : 'Binance funding rate';
const BINANCE_PREMIUM_INDEX_URL = 'https://fapi.binance.com/fapi/v1/premiumIndex';
const BINGX_PREMIUM_INDEX_URL = 'https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex';
const ENTRY_FILTER = Object.freeze({
  minAdx: 24,
  minVolumeRatio: 0.9,
  minAtrPct: 0.35,
  maxAtrPct: 4.2,
  maxEmaGapAtr: 1.4,
  maxVwapGapAtr: 1.8,
  longRsiMin: 52,
  longRsiMax: 66,
  shortRsiMin: 34,
  shortRsiMax: 48,
  minHoldMinutes: 90,
  profitLockTriggerR: 0.85,
  profitLockStopR: 0.2,
  postTp1LockStopR: 0.45
});
const DEMO_SYMBOL_BLOCK_LOSS_STREAK = Number(process.env.DEMO_SYMBOL_BLOCK_LOSS_STREAK || 2);
const DEMO_SYMBOL_BLOCK_MINUTES = Number(process.env.DEMO_SYMBOL_BLOCK_MINUTES || 720);
const DEMO_CLOSED_POSITIONS_LIMIT = Math.max(100, Number(process.env.DEMO_CLOSED_POSITIONS_LIMIT || 2000));
const DEMO_AUTOSAVE_MS = Math.max(2000, Number(process.env.DEMO_AUTOSAVE_MS || 15000));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO_STATE_PATH =
  process.env.DEMO_STATE_PATH || path.resolve(__dirname, '../data/demo-state.json');
const DEMO_STATE_BACKUP_PATH =
  process.env.DEMO_STATE_BACKUP_PATH || `${DEMO_STATE_PATH}.bak`;

const state = {
  balance: STARTING_BALANCE,
  equity: STARTING_BALANCE,
  realizedPnl: 0,
  unrealizedPnl: 0,
  totalReturnPercent: 0,
  wins: 0,
  losses: 0,
  totalTrades: 0,
  winRate: 0,
  openCount: 0,
  pendingCount: 0,
  openPositions: [],
  pendingEntries: [],
  closedPositions: []
};

const positions = new Map();
const pendingEntries = new Map();
const lastClosedAt = new Map();
const familyLossStreak = new Map();
const familyBlockedUntil = new Map();
const fundingRates = new Map();
let riskPauseUntil = 0;
let fundingRatesFetchedAt = 0;
let fundingRatesAttemptedAt = 0;
let fundingRatesInFlight = null;

const key = (symbol) => String(symbol || '').toUpperCase();
const familyKey = (symbol) => key(symbol).split('_')[0];
const roundMoney = (value) => Number((Number(value) || 0).toFixed(2));

function normalizeMarketProviderId(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return BINANCE_MARKET_PROVIDER_ID;
  if (normalized.includes('hybrid')) return HYBRID_MARKET_PROVIDER_ID;
  if (normalized.includes('bingx')) return BINGX_MARKET_PROVIDER_ID;
  return BINANCE_MARKET_PROVIDER_ID;
}

function marketProviderLabelFor(providerId) {
  const normalized = normalizeMarketProviderId(providerId);
  if (normalized === BINGX_MARKET_PROVIDER_ID) return BINGX_MARKET_PROVIDER_LABEL;
  if (normalized === HYBRID_MARKET_PROVIDER_ID) return HYBRID_MARKET_PROVIDER_LABEL;
  return BINANCE_MARKET_PROVIDER_LABEL;
}

function fundingKey(symbol, marketProviderId = BINANCE_MARKET_PROVIDER_ID) {
  return `${normalizeMarketProviderId(marketProviderId)}:${key(symbol)}`;
}

function snapshotKey(symbol, marketProviderId = BINANCE_MARKET_PROVIDER_ID) {
  return `${normalizeMarketProviderId(marketProviderId)}:${key(symbol)}`;
}

function withSnapshotProvider(snapshot, marketProviderId, marketProviderLabel) {
  if (!snapshot) return null;
  return {
    ...snapshot,
    marketProviderId: normalizeMarketProviderId(marketProviderId),
    marketProviderLabel: marketProviderLabel || marketProviderLabelFor(marketProviderId)
  };
}

function getSnapshotMarketProviderId(snapshot) {
  return normalizeMarketProviderId(snapshot?.marketProviderId || snapshot?.provider || snapshot?.source);
}

function getSnapshotMarketProviderLabel(snapshot) {
  return snapshot?.marketProviderLabel || marketProviderLabelFor(getSnapshotMarketProviderId(snapshot));
}

function inferPositionMarketProviderId(position) {
  return normalizeMarketProviderId(position?.marketProviderId || position?.marketProvider || position?.provider);
}

function inferPositionMarketProviderLabel(position) {
  return position?.marketProvider || position?.marketProviderLabel || marketProviderLabelFor(inferPositionMarketProviderId(position));
}

function buildSnapshotMap(snapshots) {
  const next = new Map();
  for (const snapshot of snapshots) {
    next.set(snapshot.symbol, snapshot);
    next.set(snapshotKey(snapshot.symbol, getSnapshotMarketProviderId(snapshot)), snapshot);
  }
  return next;
}

function getSnapshotFromMap(snapshotMap, symbol, marketProviderId = null) {
  const normalizedSymbol = key(symbol);
  if (!normalizedSymbol) return null;
  if (marketProviderId) {
    const exact = snapshotMap.get(snapshotKey(normalizedSymbol, marketProviderId));
    if (exact) return exact;
  }
  return snapshotMap.get(normalizedSymbol) || null;
}

function calculateExecutionFeeUsd(notional, feeRate = DEMO_EXECUTION_FEE_RATE) {
  return roundMoney(Math.max(0, Number(notional || 0)) * Math.max(0, Number(feeRate || 0)));
}

function getDemoSourceSnapshots(binanceSnapshots) {
  const binance = Array.isArray(binanceSnapshots)
    ? binanceSnapshots.map((snapshot) =>
        withSnapshotProvider(snapshot, BINANCE_MARKET_PROVIDER_ID, BINANCE_MARKET_PROVIDER_LABEL)
      )
    : [];
  if (DEMO_MARKET_PROVIDER === 'bingx') {
    return getAllBingxDemoMarketSnapshots({ includeCandles: false }).map((snapshot) =>
      withSnapshotProvider(snapshot, BINGX_MARKET_PROVIDER_ID, BINGX_MARKET_PROVIDER_LABEL)
    );
  }
  if (DEMO_MARKET_PROVIDER === 'hybrid') {
    const bingx = getAllBingxDemoMarketSnapshots({ includeCandles: false }).map((snapshot) =>
      withSnapshotProvider(snapshot, BINGX_MARKET_PROVIDER_ID, BINGX_MARKET_PROVIDER_LABEL)
    );
    return [...binance, ...bingx];
  }
  return binance;
}

function getFundingMeta(symbol, marketProviderId = null) {
  const providerId = normalizeMarketProviderId(
    marketProviderId || (DEMO_MARKET_PROVIDER === 'bingx' ? BINGX_MARKET_PROVIDER_ID : BINANCE_MARKET_PROVIDER_ID)
  );
  return fundingRates.get(fundingKey(symbol, providerId)) || null;
}

async function fetchFundingRatesForProvider(providerId) {
  const normalizedProviderId = normalizeMarketProviderId(providerId);
  const isBingx = normalizedProviderId === BINGX_MARKET_PROVIDER_ID;
  const response = await axios.get(
    isBingx ? BINGX_PREMIUM_INDEX_URL : BINANCE_PREMIUM_INDEX_URL,
    { timeout: 12000 }
  );
  const rows = isBingx
    ? Array.isArray(response?.data?.data)
      ? response.data.data
      : []
    : Array.isArray(response.data)
      ? response.data
      : [];
  const nextRates = new Map();

  for (const row of rows) {
    const symbol = key(isBingx ? String(row?.symbol || '').replace(/-/g, '') : row?.symbol);
    if (!symbol) continue;

    const fundingRate = Number(row?.lastFundingRate);
    nextRates.set(fundingKey(symbol, normalizedProviderId), {
      fundingRate: Number.isFinite(fundingRate) ? fundingRate : null,
      nextFundingAt: row?.nextFundingTime ? new Date(Number(row.nextFundingTime)).toISOString() : null
    });
  }

  return nextRates;
}

async function refreshFundingRates() {
  const nextRates = new Map();
  const providers =
    DEMO_MARKET_PROVIDER === 'bingx'
      ? [BINGX_MARKET_PROVIDER_ID]
      : DEMO_MARKET_PROVIDER === 'hybrid'
        ? [BINANCE_MARKET_PROVIDER_ID, BINGX_MARKET_PROVIDER_ID]
        : [BINANCE_MARKET_PROVIDER_ID];
  const results = await Promise.allSettled(providers.map((providerId) => fetchFundingRatesForProvider(providerId)));
  let success = 0;

  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    success += 1;
    for (const [symbol, meta] of result.value.entries()) nextRates.set(symbol, meta);
  }
  if (!success) throw new Error('Funding refresh unavailable');

  fundingRates.clear();
  for (const [symbol, meta] of nextRates.entries()) fundingRates.set(symbol, meta);
  fundingRatesFetchedAt = Date.now();
}

function maybeRefreshFundingRates(force = false) {
  const now = Date.now();
  if (fundingRatesInFlight) return;

  const lastAttempt = Math.max(fundingRatesFetchedAt, fundingRatesAttemptedAt);
  if (!force && lastAttempt && now - lastAttempt < DEMO_FUNDING_REFRESH_MS) return;

  fundingRatesAttemptedAt = now;
  fundingRatesInFlight = refreshFundingRates()
    .catch((error) => {
      console.warn('[demo] funding refresh failed:', error.message);
    })
    .finally(() => {
      fundingRatesInFlight = null;
    });
}

function enrichPositionFinancials(position, options = {}) {
  if (!position) return position;

  const isClosed = options.closed === true || position.status === 'CLOSED';
  const notional = Math.max(0, Number(position.notional || 0));
  const remainingNotional = Math.max(0, Number(position.remainingNotional || 0));
  const feeRate = Math.max(0, Number(position.feeRate ?? DEMO_EXECUTION_FEE_RATE));
  const openFeeUsd = roundMoney(
    position.openFeeUsd ?? calculateExecutionFeeUsd(notional, feeRate)
  );
  const partialCloseFeesUsd = roundMoney(position.partialCloseFeesUsd || 0);
  const closeFeeUsd = isClosed
    ? roundMoney(position.closeFeeUsd ?? calculateExecutionFeeUsd(remainingNotional || notional, feeRate))
    : null;
  const estimatedCloseFeeUsd = isClosed ? null : calculateExecutionFeeUsd(remainingNotional, feeRate);
  const totalFeeUsd = roundMoney(
    openFeeUsd + partialCloseFeesUsd + (isClosed ? closeFeeUsd || 0 : estimatedCloseFeeUsd || 0)
  );
  const grossPnlUsd = roundMoney(position.pnlUsd || 0);
  const netPnlUsd = roundMoney(grossPnlUsd - totalFeeUsd);
  const netPnlPercent = notional ? Number(((netPnlUsd / notional) * 100).toFixed(4)) : 0;

  const marketProviderId = inferPositionMarketProviderId(position);
  const marketProvider = inferPositionMarketProviderLabel(position);
  const fundingMeta = isClosed ? null : getFundingMeta(position.symbol, marketProviderId);
  const fundingRateValue =
    position.fundingRate ?? fundingMeta?.fundingRate ?? null;
  const fundingRate = Number.isFinite(fundingRateValue) ? Number(fundingRateValue) : null;
  const fundingRatePercent = fundingRate === null ? null : Number((fundingRate * 100).toFixed(4));

  return {
    ...position,
    provider: position.provider || marketProvider,
    marketProviderId,
    marketProvider,
    feeRate,
    feeRatePercent: Number((feeRate * 100).toFixed(4)),
    openFeeUsd,
    partialCloseFeesUsd,
    closeFeeUsd,
    estimatedCloseFeeUsd,
    totalFeeUsd,
    netPnlUsd,
    netPnlPercent,
    fundingRate,
    fundingRatePercent,
    nextFundingAt: position.nextFundingAt || fundingMeta?.nextFundingAt || null
  };
}

function buildFinancialSummary(openPositions, closedPositions) {
  const feesPaidOnClosed = closedPositions.reduce((sum, position) => sum + Number(position.totalFeeUsd || 0), 0);
  const feesPaidOnOpen = openPositions.reduce(
    (sum, position) => sum + Number(position.openFeeUsd || 0) + Number(position.partialCloseFeesUsd || 0),
    0
  );
  const estimatedExitFeesUsd = openPositions.reduce(
    (sum, position) => sum + Number(position.estimatedCloseFeeUsd || 0),
    0
  );
  const feesPaidUsd = roundMoney(feesPaidOnClosed + feesPaidOnOpen);
  const totalFeesEstimateUsd = roundMoney(feesPaidUsd + estimatedExitFeesUsd);
  const netRealizedPnlUsd = roundMoney(state.realizedPnl - feesPaidUsd);
  const netUnrealizedPnlUsd = roundMoney(state.unrealizedPnl - estimatedExitFeesUsd);
  const netEquityEstimate = roundMoney(STARTING_BALANCE + netRealizedPnlUsd + netUnrealizedPnlUsd);

  return {
    feesPaidUsd,
    estimatedExitFeesUsd: roundMoney(estimatedExitFeesUsd),
    totalFeesEstimateUsd,
    netRealizedPnlUsd,
    netUnrealizedPnlUsd,
    netEquityEstimate
  };
}

function hasOpenForFamily(symbol) {
  const family = familyKey(symbol);
  for (const p of positions.values()) {
    if (familyKey(p.symbol) === family) return true;
  }
  return false;
}

function hasPendingForFamily(symbol) {
  const family = familyKey(symbol);
  for (const p of pendingEntries.values()) {
    if (familyKey(p.symbol) === family) return true;
  }
  return false;
}

function clearPendingForFamily(symbol) {
  const family = familyKey(symbol);
  for (const [id, p] of pendingEntries.entries()) {
    if (familyKey(p.symbol) === family) pendingEntries.delete(id);
  }
}

function dedupeFamiliesInMemory() {
  const seenOpen = new Set();
  for (const [id, p] of [...positions.entries()]) {
    const family = familyKey(p.symbol);
    if (seenOpen.has(family)) {
      positions.delete(id);
      continue;
    }
    seenOpen.add(family);
  }

  const seenPending = new Set();
  for (const [id, p] of [...pendingEntries.entries()]) {
    const family = familyKey(p.symbol);
    if (seenPending.has(family) || seenOpen.has(family)) {
      pendingEntries.delete(id);
      continue;
    }
    seenPending.add(family);
  }
}

function ensureDemoStateDir() {
  fs.mkdirSync(path.dirname(DEMO_STATE_PATH), { recursive: true });
}

function writeJsonAtomic(filePath, payload) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, payload, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw) return null;
  return JSON.parse(raw);
}

function persistDemoState() {
  try {
    ensureDemoStateDir();
    const payload = {
      meta: {
        marketProvider: DEMO_MARKET_PROVIDER
      },
      state,
      positions: Array.from(positions.values()),
      pendingEntries: Array.from(pendingEntries.values()),
      lastClosedAt: Array.from(lastClosedAt.entries()),
      familyLossStreak: Array.from(familyLossStreak.entries()),
      familyBlockedUntil: Array.from(familyBlockedUntil.entries()),
      riskPauseUntil
    };
    const encoded = JSON.stringify(payload);
    writeJsonAtomic(DEMO_STATE_PATH, encoded);
    writeJsonAtomic(DEMO_STATE_BACKUP_PATH, encoded);
  } catch (error) {
    console.warn('[demo] persist failed:', error.message);
  }
}

function hydrateDemoState() {
  try {
    let parsed = null;
    let loadedFrom = '';
    try {
      parsed = readJsonSafe(DEMO_STATE_PATH);
      loadedFrom = DEMO_STATE_PATH;
    } catch (_primaryError) {
      parsed = null;
    }
    if (!parsed) {
      try {
        parsed = readJsonSafe(DEMO_STATE_BACKUP_PATH);
        loadedFrom = DEMO_STATE_BACKUP_PATH;
      } catch (_backupError) {
        parsed = null;
      }
    }
    if (!parsed) return;
    if ((parsed?.meta?.marketProvider || 'binance') !== DEMO_MARKET_PROVIDER) {
      console.warn(
        `[demo] state provider changed from ${parsed?.meta?.marketProvider || 'binance'} to ${DEMO_MARKET_PROVIDER}; resetting local demo state`
      );
      return;
    }

    if (parsed?.state && typeof parsed.state === 'object') {
      Object.assign(state, parsed.state);
    }
    positions.clear();
    for (const p of parsed?.positions || []) {
      if (p?.symbol) positions.set(key(p.symbol), p);
    }
    pendingEntries.clear();
    for (const p of parsed?.pendingEntries || []) {
      if (p?.symbol) pendingEntries.set(key(p.symbol), p);
    }
    lastClosedAt.clear();
    for (const entry of parsed?.lastClosedAt || []) {
      if (Array.isArray(entry) && entry.length === 2) {
        lastClosedAt.set(familyKey(entry[0]), Number(entry[1]) || Date.now());
      }
    }
    familyLossStreak.clear();
    for (const entry of parsed?.familyLossStreak || []) {
      if (Array.isArray(entry) && entry.length === 2) {
        familyLossStreak.set(String(entry[0]), Number(entry[1]) || 0);
      }
    }
    familyBlockedUntil.clear();
    for (const entry of parsed?.familyBlockedUntil || []) {
      if (Array.isArray(entry) && entry.length === 2) {
        familyBlockedUntil.set(String(entry[0]), Number(entry[1]) || 0);
      }
    }
    riskPauseUntil = Number(parsed?.riskPauseUntil || 0);
    dedupeFamiliesInMemory();
    if (loadedFrom === DEMO_STATE_BACKUP_PATH) {
      console.warn(`[demo] loaded state from backup: ${DEMO_STATE_BACKUP_PATH}`);
      persistDemoState();
    }
  } catch (error) {
    console.warn('[demo] hydrate failed:', error.message);
  }
}

function isRiskPaused() {
  if (!DEMO_RISK_PAUSE_ENABLED) return false;
  if (!riskPauseUntil || Date.now() >= riskPauseUntil) return false;
  return riskPauseSnapshot().shouldPause;
}

function latestClosedAtMs() {
  let latest = 0;
  for (const ts of lastClosedAt.values()) {
    const n = Number(ts || 0);
    if (n > latest) latest = n;
  }
  return latest;
}

function maybeReleaseRiskPause() {
  if (!DEMO_RISK_PAUSE_ENABLED || !riskPauseUntil) return false;
  const now = Date.now();
  if (now >= riskPauseUntil) {
    riskPauseUntil = 0;
    return true;
  }
  if (positions.size > 0) return false;
  const snapshot = riskPauseSnapshot();
  if (!snapshot.shouldPause) {
    riskPauseUntil = 0;
    return true;
  }

  const lastClose = latestClosedAtMs();
  if (!lastClose) return false;
  if (now - lastClose < DEMO_IDLE_RISK_RESET_MINUTES * 60 * 1000) return false;

  riskPauseUntil = 0;
  return true;
}

function quoteVolumeOf(snapshot) {
  const q = Number(snapshot?.quoteVolume || 0);
  if (q > 0) return q;
  const p = Number(snapshot?.price || 0);
  const v = Number(snapshot?.volume || 0);
  if (p > 0 && v > 0) return p * v;
  return 0;
}

function hasLiquidity(snapshot) {
  const providerId = getSnapshotMarketProviderId(snapshot);
  const minQuoteVolume =
    providerId === BINGX_MARKET_PROVIDER_ID
      ? DEMO_MIN_QUOTE_VOLUME_USDT_BINGX
      : DEMO_MIN_QUOTE_VOLUME_USDT;
  if (minQuoteVolume <= 0) return true;
  return quoteVolumeOf(snapshot) >= minQuoteVolume;
}

function isPauseRelevantTrade(closed) {
  const reason = String(closed?.closeReason || '');
  return !['manualClose', 'strategyPrune', 'maxOpenTrim'].includes(reason);
}

function isHardLossTrade(closed) {
  const reason = String(closed?.closeReason || '');
  return Number(closed?.pnlUsd || 0) < 0 && ['stopLoss', 'signalFlip'].includes(reason);
}

function riskPauseSnapshot() {
  const recent = state.closedPositions
    .filter(isPauseRelevantTrade)
    .slice(0, DEMO_RISK_LOOKBACK_TRADES);

  let consecutiveHardLosses = 0;
  for (const trade of recent) {
    if (isHardLossTrade(trade)) consecutiveHardLosses += 1;
    else break;
  }

  const wins = recent.filter((x) => Number(x.pnlUsd) > 0).length;
  const winRate = recent.length ? (wins / recent.length) * 100 : 100;

  return {
    recent,
    winRate,
    consecutiveHardLosses,
    shouldPause:
      recent.length >= DEMO_RISK_LOOKBACK_MIN_TRADES &&
      consecutiveHardLosses >= DEMO_RISK_CONSECUTIVE_STOP_LOSSES &&
      winRate < DEMO_RISK_MIN_WIN_RATE
  };
}

function updateRiskGuards(closed) {
  const family = familyKey(closed.symbol);
  const prevStreak = Number(familyLossStreak.get(family) || 0);
  const nextStreak = closed.pnlUsd < 0 ? prevStreak + 1 : 0;
  familyLossStreak.set(family, nextStreak);

  if (nextStreak >= DEMO_SYMBOL_BLOCK_LOSS_STREAK) {
    familyBlockedUntil.set(family, Date.now() + DEMO_SYMBOL_BLOCK_MINUTES * 60 * 1000);
  }

  if (!DEMO_RISK_PAUSE_ENABLED) return;
  const snapshot = riskPauseSnapshot();
  if (snapshot.shouldPause) {
    riskPauseUntil = Date.now() + DEMO_RISK_PAUSE_MINUTES * 60 * 1000;
  }
}

function pnlPercent(side, entry, exit) {
  if (!entry || !exit) return 0;
  return side === RECOMMENDATION.long ? ((exit - entry) / entry) * 100 : ((entry - exit) / entry) * 100;
}

function roundLevel(value) {
  if (!Number.isFinite(Number(value))) return null;
  const abs = Math.abs(Number(value));
  if (abs >= 1) return Number(Number(value).toFixed(4));
  if (abs >= 0.1) return Number(Number(value).toFixed(5));
  if (abs >= 0.01) return Number(Number(value).toFixed(6));
  return Number(Number(value).toFixed(7));
}

function deriveTradeLevels(side, signal, entry) {
  const actualEntry = Number(entry || 0);
  const baseEntry = Number(signal?.entry || actualEntry);
  const baseStop = Number(signal?.stopLoss || 0);
  const baseTp1 = Number(signal?.takeProfit?.tp1 || 0);
  const baseTp2 = Number(signal?.takeProfit?.tp2 || baseTp1 || 0);

  if (!actualEntry || !baseEntry || !baseStop || !baseTp1) return null;

  const baseRisk = Math.abs(baseEntry - baseStop);
  if (!Number.isFinite(baseRisk) || baseRisk <= 0) return null;

  const riskPct = baseRisk / baseEntry;
  const rr1 = Math.abs(baseTp1 - baseEntry) / baseRisk;
  const rr2 = baseTp2 ? Math.abs(baseTp2 - baseEntry) / baseRisk : rr1;

  if (!Number.isFinite(riskPct) || riskPct <= 0) return null;
  if (!Number.isFinite(rr1) || rr1 <= 0) return null;
  if (!Number.isFinite(rr2) || rr2 < rr1) return null;

  let stopLoss = null;
  let tp1 = null;
  let tp2 = null;

  if (side === RECOMMENDATION.long) {
    stopLoss = actualEntry * (1 - riskPct);
    tp1 = actualEntry * (1 + riskPct * rr1);
    tp2 = actualEntry * (1 + riskPct * rr2);
    if (!(stopLoss < actualEntry && tp1 > actualEntry && tp2 >= tp1)) return null;
  } else if (side === RECOMMENDATION.short) {
    stopLoss = actualEntry * (1 + riskPct);
    tp1 = actualEntry * (1 - riskPct * rr1);
    tp2 = actualEntry * (1 - riskPct * rr2);
    if (!(stopLoss > actualEntry && tp1 < actualEntry && tp2 <= tp1)) return null;
  } else {
    return null;
  }

  const liveRiskPct = (Math.abs(actualEntry - stopLoss) / actualEntry) * 100;
  if (!Number.isFinite(liveRiskPct) || liveRiskPct <= 0 || liveRiskPct > DEMO_MAX_ENTRY_RISK_PCT) {
    return null;
  }

  return {
    stopLoss: roundLevel(stopLoss),
    tp1: roundLevel(tp1),
    tp2: roundLevel(tp2),
    liveRiskPct: Number(liveRiskPct.toFixed(3)),
    rr1: Number(rr1.toFixed(3)),
    rr2: Number(rr2.toFixed(3))
  };
}

function passesEntryFilter(snapshot, picked) {
  const indicators = picked?.indicators;
  const side = picked?.signal?.recommendation;
  const price = Number(snapshot?.price || picked?.signal?.entry || 0);
  if (!indicators || ![RECOMMENDATION.long, RECOMMENDATION.short].includes(side) || !price) return false;

  const adx = Number(indicators?.adx14?.adx || 0);
  const volumeRatio = Number(indicators?.volumeRatio || 0);
  const atrPct = Number(indicators?.atrPercent || 0);
  const atr = Number(indicators?.atr14 || 0);
  const rsi = Number(indicators?.rsi14 || 0);
  const ema21 = Number(indicators?.ema21 || price);
  const vwap20 = Number(indicators?.vwap20 || price);
  const donchMid = Number(indicators?.donchian20?.mid || price);

  if (adx < ENTRY_FILTER.minAdx) return false;
  if (volumeRatio < ENTRY_FILTER.minVolumeRatio) return false;
  if (atrPct < ENTRY_FILTER.minAtrPct || atrPct > ENTRY_FILTER.maxAtrPct) return false;
  if (atr <= 0) return false;

  const emaGapAtr = Math.abs(price - ema21) / atr;
  const vwapGapAtr = Math.abs(price - vwap20) / atr;
  if (emaGapAtr > ENTRY_FILTER.maxEmaGapAtr) return false;
  if (vwapGapAtr > ENTRY_FILTER.maxVwapGapAtr) return false;

  if (side === RECOMMENDATION.long) {
    if (!(price > ema21 && price > vwap20 && price >= donchMid)) return false;
    if (rsi < ENTRY_FILTER.longRsiMin || rsi > ENTRY_FILTER.longRsiMax) return false;
    return true;
  }

  if (side === RECOMMENDATION.short) {
    if (!(price < ema21 && price < vwap20 && price <= donchMid)) return false;
    if (rsi < ENTRY_FILTER.shortRsiMin || rsi > ENTRY_FILTER.shortRsiMax) return false;
    return true;
  }

  return false;
}

function isStrongSignal(signal) {
  if (!signal) return false;
  if (![RECOMMENDATION.long, RECOMMENDATION.short].includes(signal.recommendation)) return false;
  if ((signal.confidence || 0) < MIN_CONFIDENCE) return false;
  if (signal.diagnostics?.qualified === false) return false;
  if (Math.abs(signal?.diagnostics?.scoreDelta || 0) < DEMO_MIN_SCORE_DELTA) return false;
  if ((signal?.diagnostics?.riskRewardTp1 || 0) < DEMO_MIN_RR_TP1) return false;
  if (signal?.diagnostics?.trendBias === 'MIXED') return false;
  if (signal?.diagnostics?.marketRegime !== MARKET_REGIME.trending) return false;
  if (signal?.diagnostics?.adxStrong === false) return false;
  if (signal?.diagnostics?.volumeOk === false) return false;
  if (signal?.diagnostics?.volatilityOk === false) return false;
  return true;
}

function isFallbackSignal(signal) {
  if (!signal) return false;
  if (![RECOMMENDATION.long, RECOMMENDATION.short].includes(signal.recommendation)) return false;
  if ((signal.confidence || 0) < Math.max(65, MIN_CONFIDENCE - 8)) return false;
  if (signal.diagnostics?.qualified === false) return false;
  if (Math.abs(signal?.diagnostics?.scoreDelta || 0) < Math.max(5, DEMO_MIN_SCORE_DELTA - 3)) return false;
  if ((signal?.diagnostics?.riskRewardTp1 || 0) < Math.max(1.05, DEMO_MIN_RR_TP1 - 0.15)) return false;
  if (signal?.diagnostics?.trendBias === 'MIXED') return false;
  return true;
}

function candidatesFor(snapshot, { relaxed = false } = {}) {
  const intervals = snapshot?.intervals || {};
  return DEMO_TIMEFRAME_OPTIONS
    .map((tf) => {
      const signal = intervals?.[tf]?.signal;
      const indicators = intervals?.[tf]?.indicators;
      if (relaxed ? !isFallbackSignal(signal) : !isStrongSignal(signal)) return null;
      return { timeframe: tf, signal, indicators };
    })
    .filter(Boolean);
}

function bestCandidate(candidates) {
  if (!candidates.length) return null;
  return [...candidates].sort((a, b) => (b.signal.confidence || 0) - (a.signal.confidence || 0))[0];
}

function isConfluenceCandidate(signal) {
  if (!signal) return false;
  if (![RECOMMENDATION.long, RECOMMENDATION.short].includes(signal.recommendation)) return false;
  if ((signal.confidence || 0) < DEMO_MTF_MIN_CONFIDENCE) return false;
  if (signal?.diagnostics?.qualified === false) return false;
  return true;
}

function hasMtfConfluence(snapshot, picked) {
  if (!DEMO_REQUIRE_MTF_CONFLUENCE) return true;
  const intervals = snapshot?.intervals || {};
  const side = picked?.signal?.recommendation;
  if (![RECOMMENDATION.long, RECOMMENDATION.short].includes(side)) return false;

  const otherTfs = DEMO_TIMEFRAME_OPTIONS.filter((tf) => tf !== picked.timeframe);
  if (!otherTfs.length) return true;

  for (const tf of otherTfs) {
    const otherSignal = intervals?.[tf]?.signal;
    if (!isConfluenceCandidate(otherSignal)) return false;
    if (otherSignal.recommendation !== side) return false;
    if (Math.abs(otherSignal?.diagnostics?.scoreDelta || 0) < Math.max(2, DEMO_MIN_SCORE_DELTA - 1)) return false;
  }

  return true;
}

function opportunityRank(snapshot, picked) {
  const confidence = Number(picked?.signal?.confidence || 0);
  const scoreDelta = Math.abs(Number(picked?.signal?.diagnostics?.scoreDelta || 0));
  const rr = Number(picked?.signal?.diagnostics?.riskRewardTp1 || 0);
  const adx = Number(picked?.indicators?.adx14?.adx || 0);
  const volumeRatio = Number(picked?.indicators?.volumeRatio || 0);
  const trendBias = String(picked?.signal?.diagnostics?.trendBias || 'MIXED');
  const side = picked?.signal?.recommendation;
  const trendAligned =
    (side === RECOMMENDATION.long && trendBias === 'BULLISH') || (side === RECOMMENDATION.short && trendBias === 'BEARISH');
  const confluenceBonus = hasMtfConfluence(snapshot, picked) ? 14 : -12;

  return (
    confidence +
    scoreDelta * 2.8 +
    rr * 6.5 +
    Math.max(0, adx - 20) * 0.45 +
    Math.max(0, volumeRatio - 1) * 7 +
    (trendAligned ? 6 : -4) +
    confluenceBonus
  );
}

async function chooseTimeframe(symbol, candidates) {
  if (!DEMO_USE_LLM_TIMEFRAME || !isLlmEnabled()) return bestCandidate(candidates);

  const decision = await decideLiveTimeframe({
    symbol,
    candidates: candidates.map((c) => ({
      timeframe: c.timeframe,
      confidence: c.signal.confidence,
      recommendation: c.signal.recommendation,
      diagnostics: c.signal.diagnostics,
      entry: c.signal.entry,
      stopLoss: c.signal.stopLoss,
      tp1: c.signal.takeProfit?.tp1,
      tp2: c.signal.takeProfit?.tp2
    }))
  });

  if (decision.timeframe && decision.timeframe !== 'skip') {
    const selected = candidates.find((c) => c.timeframe === decision.timeframe);
    if (selected) return selected;
  }

  return bestCandidate(candidates);
}

function shouldTriggerPending(side, preferredEntry, marketPrice) {
  if (!preferredEntry || !marketPrice) return false;
  if (side === RECOMMENDATION.long) return marketPrice <= preferredEntry;
  if (side === RECOMMENDATION.short) return marketPrice >= preferredEntry;
  return false;
}

function allowIdleMarketEntry() {
  if (DEMO_IDLE_MARKET_ENTRY_MINUTES <= 0) return false;
  if (positions.size > 0) return false;
  const lastClose = latestClosedAtMs();
  if (!lastClose) return false;
  return Date.now() - lastClose >= DEMO_IDLE_MARKET_ENTRY_MINUTES * 60 * 1000;
}

function isStalePending(pending) {
  if (DEMO_PENDING_MARKET_FALLBACK_MINUTES <= 0) return false;
  const createdAt = new Date(pending?.createdAt || 0).getTime();
  if (!Number.isFinite(createdAt)) return false;
  return Date.now() - createdAt >= DEMO_PENDING_MARKET_FALLBACK_MINUTES * 60 * 1000;
}

async function createPosition(snapshot, timeframe, signal, entryOverride = null) {
  const entry = Number(entryOverride || snapshot.price || signal.entry);
  if (!entry || !signal.stopLoss || !signal?.takeProfit?.tp1) return false;
  if (hasOpenForFamily(snapshot.symbol)) return false;
  const levels = deriveTradeLevels(signal.recommendation, signal, entry);
  if (!levels) return false;

  const notional = MARGIN_PER_TRADE * LEVERAGE;
  const executionStatus = getExecutionStatus();
  const marketProviderId = getSnapshotMarketProviderId(snapshot);
  const marketProvider = getSnapshotMarketProviderLabel(snapshot);
  const shouldMirrorToBingx = executionStatus.enabled && marketProviderId === BINGX_MARKET_PROVIDER_ID;
  let execution = null;
  let provider = marketProvider;
  if (shouldMirrorToBingx) {
    try {
      execution = await executeEntryOrder({
        symbol: snapshot.symbol,
        side: signal.recommendation,
        leverage: LEVERAGE,
        notional,
        entryPrice: entry
      });
      provider = execution.providerLabel || provider;
    } catch (error) {
      console.warn(`[demo] execution open failed for ${snapshot.symbol}: ${error.message}`);
      return false;
    }
  }

  const position = {
    symbol: snapshot.symbol,
    timeframe,
    side: signal.recommendation,
    provider,
    marketProviderId,
    marketProvider,
    openedAt: new Date().toISOString(),
    entry,
    stopLoss: levels.stopLoss,
    initialStopLoss: levels.stopLoss,
    initialRiskDistance: roundLevel(Math.abs(entry - levels.stopLoss)),
    tp1: levels.tp1,
    tp2: levels.tp2,
    confidence: Number(signal.confidence || 0),
    margin: MARGIN_PER_TRADE,
    leverage: LEVERAGE,
    notional,
    remainingNotional: notional,
    feeRate: DEMO_EXECUTION_FEE_RATE,
    openFeeUsd: calculateExecutionFeeUsd(notional, DEMO_EXECUTION_FEE_RATE),
    partialCloseFeesUsd: 0,
    partialRealizedPnlUsd: 0,
    liveRiskPct: levels.liveRiskPct,
    rr1: levels.rr1,
    rr2: levels.rr2,
    profitLockStage: 0,
    tp1Hit: false,
    status: 'OPEN',
    executionMode: execution?.executionMode || 'INTERNAL',
    executionSymbol: execution?.exchangeSymbol || null,
    executionOrderId: execution?.orderId || null,
    executionQuantity: execution?.quantity || null,
    executionRemainingQuantity: execution?.quantity || null,
    executionQuantityPrecision: execution?.quantityPrecision ?? null
  };

  positions.set(key(snapshot.symbol), position);
  clearPendingForFamily(snapshot.symbol);
  persistDemoState();
  notifyPositionOpened(position);
  return true;
}

async function realizePartial(position, exitPrice, fraction, reason) {
  const partNotional = Math.max(0, position.remainingNotional * fraction);
  if (!partNotional) return false;

  if (position.executionMode === 'BINGX_MIRROR') {
    try {
      const execution = await executeReduceOnlyExit(position, fraction);
      if (execution.skipped) return false;
      position.executionRemainingQuantity = execution.remainingQuantity;
      if (execution.orderId) position.executionLastOrderId = execution.orderId;
    } catch (error) {
      console.warn(`[demo] execution partial close failed for ${position.symbol}: ${error.message}`);
      return false;
    }
  }

  const pnlPct = pnlPercent(position.side, position.entry, exitPrice);
  const pnlUsd = (pnlPct / 100) * partNotional;
  const feeUsd = calculateExecutionFeeUsd(partNotional, position.feeRate);

  state.balance += pnlUsd;
  state.realizedPnl += pnlUsd;

  position.remainingNotional = Number((position.remainingNotional - partNotional).toFixed(4));
  position.partialRealizedPnlUsd = Number((position.partialRealizedPnlUsd + pnlUsd).toFixed(2));
  position.partialCloseFeesUsd = roundMoney((position.partialCloseFeesUsd || 0) + feeUsd);
  position.lastPartialReason = reason;
  return true;
}

async function closePosition(position, exitPrice, reason) {
  if (position.executionMode === 'BINGX_MIRROR') {
    try {
      const execution = await executeReduceOnlyExit(position, 1);
      position.executionRemainingQuantity = execution.remainingQuantity;
      if (execution.orderId) position.executionLastOrderId = execution.orderId;
    } catch (error) {
      console.warn(`[demo] execution close failed for ${position.symbol}: ${error.message}`);
      return false;
    }
  }

  const finalLegPct = pnlPercent(position.side, position.entry, exitPrice);
  const finalLegPnlUsd = (finalLegPct / 100) * position.remainingNotional;
  const totalPnlUsd = position.partialRealizedPnlUsd + finalLegPnlUsd;
  const totalPnlPct = position.notional ? (totalPnlUsd / position.notional) * 100 : 0;
  const fundingMeta = getFundingMeta(position.symbol, inferPositionMarketProviderId(position));

  const closed = enrichPositionFinancials({
    ...position,
    status: 'CLOSED',
    closedAt: new Date().toISOString(),
    exit: Number(exitPrice),
    closeReason: reason,
    pnlPercent: Number(totalPnlPct.toFixed(4)),
    pnlUsd: Number(totalPnlUsd.toFixed(2)),
    closeFeeUsd: calculateExecutionFeeUsd(position.remainingNotional, position.feeRate),
    fundingRate: position.fundingRate ?? fundingMeta?.fundingRate ?? null,
    nextFundingAt: position.nextFundingAt || fundingMeta?.nextFundingAt || null
  }, { closed: true });

  state.balance += finalLegPnlUsd;
  state.realizedPnl += finalLegPnlUsd;
  state.totalTrades += 1;
  if (closed.pnlUsd >= 0) state.wins += 1;
  else state.losses += 1;

  positions.delete(key(position.symbol));
  lastClosedAt.set(familyKey(position.symbol), Date.now());
  state.closedPositions.unshift(closed);
  state.closedPositions = state.closedPositions.slice(0, DEMO_CLOSED_POSITIONS_LIMIT);
  updateRiskGuards(closed);
  persistDemoState();
  notifyPositionClosed(closed);
  return true;
}

function applyProfitLock(position, price) {
  const baseStop = Number(position.initialStopLoss || position.stopLoss || 0);
  const risk = Number(position.initialRiskDistance || Math.abs(position.entry - baseStop));
  if (!risk || !price) return;

  if (position.side === RECOMMENDATION.long) {
    const lock1Trigger = position.entry + risk * ENTRY_FILTER.profitLockTriggerR;
    const lock1Stop = roundLevel(position.entry + risk * ENTRY_FILTER.profitLockStopR);
    const lock2Stop = roundLevel(position.entry + risk * ENTRY_FILTER.postTp1LockStopR);

    if (!position.tp1Hit && price >= lock1Trigger && position.stopLoss < lock1Stop) {
      position.stopLoss = lock1Stop;
      position.profitLockStage = Math.max(position.profitLockStage || 0, 1);
    }

    if (position.tp1Hit && position.stopLoss < lock2Stop) {
      position.stopLoss = lock2Stop;
      position.profitLockStage = Math.max(position.profitLockStage || 0, 2);
    }
  }

  if (position.side === RECOMMENDATION.short) {
    const lock1Trigger = position.entry - risk * ENTRY_FILTER.profitLockTriggerR;
    const lock1Stop = roundLevel(position.entry - risk * ENTRY_FILTER.profitLockStopR);
    const lock2Stop = roundLevel(position.entry - risk * ENTRY_FILTER.postTp1LockStopR);

    if (!position.tp1Hit && price <= lock1Trigger && position.stopLoss > lock1Stop) {
      position.stopLoss = lock1Stop;
      position.profitLockStage = Math.max(position.profitLockStage || 0, 1);
    }

    if (position.tp1Hit && position.stopLoss > lock2Stop) {
      position.stopLoss = lock2Stop;
      position.profitLockStage = Math.max(position.profitLockStage || 0, 2);
    }
  }
}

function stopExitReason(position) {
  if (position.side === RECOMMENDATION.long && position.stopLoss > position.entry) return 'profitLockStop';
  if (position.side === RECOMMENDATION.short && position.stopLoss < position.entry) return 'profitLockStop';
  if (position.stopLoss === position.entry) return 'breakevenStop';
  return 'stopLoss';
}

async function evaluatePosition(snapshot, signal, position) {
  const price = Number(snapshot.price);
  if (!price) return;
  applyProfitLock(position, price);

  if (position.side === RECOMMENDATION.long) {
    if (!position.tp1Hit && price >= position.tp1) {
      const realized = await realizePartial(position, position.tp1, 0.5, 'tp1');
      if (!realized) return;
      position.tp1Hit = true;
      applyProfitLock(position, position.tp1);
      return;
    }
    if (price <= position.stopLoss) {
      return closePosition(position, position.stopLoss, stopExitReason(position));
    }
    if (price >= position.tp2) return closePosition(position, position.tp2, position.tp1Hit ? 'tp2AfterTp1' : 'tp2');
    if (signal?.recommendation === RECOMMENDATION.short && (signal?.confidence || 0) >= MIN_CONFIDENCE + 8) {
      return closePosition(position, price, 'signalFlip');
    }
  }

  if (position.side === RECOMMENDATION.short) {
    if (!position.tp1Hit && price <= position.tp1) {
      const realized = await realizePartial(position, position.tp1, 0.5, 'tp1');
      if (!realized) return;
      position.tp1Hit = true;
      applyProfitLock(position, position.tp1);
      return;
    }
    if (price >= position.stopLoss) {
      return closePosition(position, position.stopLoss, stopExitReason(position));
    }
    if (price <= position.tp2) return closePosition(position, position.tp2, position.tp1Hit ? 'tp2AfterTp1' : 'tp2');
    if (signal?.recommendation === RECOMMENDATION.long && (signal?.confidence || 0) >= MIN_CONFIDENCE + 8) {
      return closePosition(position, price, 'signalFlip');
    }
  }
}

function canOpen(symbol) {
  if (isRiskPaused()) return false;
  if (hasOpenForFamily(symbol)) return false;
  if (hasPendingForFamily(symbol)) return false;
  if (positions.size >= DEMO_MAX_OPEN_POSITIONS) return false;

  const family = familyKey(symbol);
  const blockedUntil = Number(familyBlockedUntil.get(family) || 0);
  if (blockedUntil > Date.now()) return false;
  if (blockedUntil) familyBlockedUntil.delete(family);

  const last = lastClosedAt.get(family);
  if (!last) return true;
  return Date.now() - last >= DEMO_COOLDOWN_MINUTES * 60 * 1000;
}

function prunePendingByPolicy() {
  if (!pendingEntries.size) return false;
  const now = Date.now();
  let changed = false;

  for (const [id, pending] of [...pendingEntries.entries()]) {
    const validTimeframe = DEMO_TIMEFRAME_OPTIONS.includes(pending.timeframe);
    const expiresAt = new Date(pending.expiresAt || 0).getTime();
    const expired = Number.isFinite(expiresAt) ? now > expiresAt : true;
    if (!validTimeframe || expired) {
      pendingEntries.delete(id);
      changed = true;
    }
  }

  return changed;
}

async function pruneOpenPositions(snapshotMap) {
  if (!DEMO_AUTO_PRUNE_OPEN_POSITIONS) return;

  for (const position of [...positions.values()]) {
    const snapshot = getSnapshotFromMap(snapshotMap, position.symbol, inferPositionMarketProviderId(position));
    const signal = snapshot?.intervals?.[position.timeframe]?.signal;
    const invalidTimeframe = !DEMO_TIMEFRAME_OPTIONS.includes(position.timeframe);
    const heldMs = Date.now() - new Date(position.openedAt).getTime();
    const heldLongEnough = heldMs >= ENTRY_FILTER.minHoldMinutes * 60 * 1000;
    const oppositeSignal =
      heldLongEnough &&
      signal &&
      [RECOMMENDATION.long, RECOMMENDATION.short].includes(signal.recommendation) &&
      signal.recommendation !== position.side &&
      (signal.confidence || 0) >= MIN_CONFIDENCE;

    if (invalidTimeframe || oppositeSignal) {
      const exit = Number(snapshot?.price || position.entry);
      await closePosition(position, exit, 'strategyPrune');
    }
  }

  if (positions.size > DEMO_MAX_OPEN_POSITIONS) {
    const extras = positions.size - DEMO_MAX_OPEN_POSITIONS;
    const toTrim = [...positions.values()]
      .sort((a, b) => new Date(a.openedAt).getTime() - new Date(b.openedAt).getTime())
      .slice(0, extras);
    for (const position of toTrim) {
      const snapshot = getSnapshotFromMap(snapshotMap, position.symbol, inferPositionMarketProviderId(position));
      const exit = Number(snapshot?.price || position.entry);
      await closePosition(position, exit, 'maxOpenTrim');
    }
  }
}

function upsertPending(snapshot, picked) {
  if (!DEMO_USE_PENDING_LIMIT) return;
  if (hasOpenForFamily(snapshot.symbol)) return;
  const preferred = Number(picked?.signal?.entryPlan?.preferredEntry || 0);
  if (!preferred) return;

  const existingPending = Array.from(pendingEntries.values()).find(
    (p) => familyKey(p.symbol) === familyKey(snapshot.symbol)
  );
  clearPendingForFamily(snapshot.symbol);
  const nextPending = {
    symbol: snapshot.symbol,
    provider: getSnapshotMarketProviderLabel(snapshot),
    marketProviderId: getSnapshotMarketProviderId(snapshot),
    timeframe: picked.timeframe,
    side: picked.signal.recommendation,
    preferredEntry: preferred,
    currentPrice: Number(snapshot.price || 0),
    confidence: Number(picked.signal.confidence || 0),
    reason: picked.signal?.entryPlan?.type || 'PULLBACK_LIMIT',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  };
  pendingEntries.set(key(snapshot.symbol), nextPending);
  persistDemoState();

  const isSameAsExisting =
    existingPending &&
    existingPending.symbol === nextPending.symbol &&
    existingPending.timeframe === nextPending.timeframe &&
    existingPending.side === nextPending.side &&
    Math.abs(Number(existingPending.preferredEntry || 0) - Number(nextPending.preferredEntry || 0)) < 1e-10;
  if (!isSameAsExisting) notifyPendingCreated(nextPending);
}

async function tryActivatePending(snapshot) {
  const pending = pendingEntries.get(key(snapshot.symbol));
  if (!pending) return false;
  if (pending.marketProviderId && pending.marketProviderId !== getSnapshotMarketProviderId(snapshot)) {
    return false;
  }
  if (positions.size >= DEMO_MAX_OPEN_POSITIONS) return false;
  if (hasOpenForFamily(snapshot.symbol) && !positions.has(key(snapshot.symbol))) {
    pendingEntries.delete(key(snapshot.symbol));
    persistDemoState();
    return false;
  }

  const price = Number(snapshot.price || 0);
  if (!price) return false;

  if (Date.now() > new Date(pending.expiresAt).getTime()) {
    pendingEntries.delete(key(snapshot.symbol));
    persistDemoState();
    return false;
  }

  if (!shouldTriggerPending(pending.side, pending.preferredEntry, price)) {
    if (
      isStalePending(pending) &&
      !isRiskPaused() &&
      !hasOpenForFamily(snapshot.symbol) &&
      hasLiquidity(snapshot)
    ) {
      const fallbackSignal = snapshot?.intervals?.[pending.timeframe]?.signal;
      const fallbackIndicators = snapshot?.intervals?.[pending.timeframe]?.indicators;
      const canFallbackMarket =
        fallbackSignal &&
        fallbackSignal.recommendation === pending.side &&
        passesEntryFilter(snapshot, {
          timeframe: pending.timeframe,
          signal: fallbackSignal,
          indicators: fallbackIndicators
        }) &&
        (isStrongSignal(fallbackSignal) || (allowIdleMarketEntry() && isFallbackSignal(fallbackSignal)));
      if (canFallbackMarket) {
        return createPosition(snapshot, pending.timeframe, fallbackSignal, price);
      }
    }
    pending.currentPrice = price;
    return false;
  }

  const signal = snapshot?.intervals?.[pending.timeframe]?.signal;
  const indicators = snapshot?.intervals?.[pending.timeframe]?.indicators;
  if (
    !signal ||
    signal.recommendation !== pending.side ||
    !passesEntryFilter(snapshot, {
      timeframe: pending.timeframe,
      signal,
      indicators
    })
  ) {
    pendingEntries.delete(key(snapshot.symbol));
    persistDemoState();
    return false;
  }

  return createPosition(snapshot, pending.timeframe, signal, price);
}

function recalc(snapshotsMap) {
  maybeRefreshFundingRates();

  let unrealized = 0;
  const open = [];

  for (const p of positions.values()) {
    const price = Number(
      getSnapshotFromMap(snapshotsMap, p.symbol, inferPositionMarketProviderId(p))?.price || p.entry
    );
    const currentLegPct = pnlPercent(p.side, p.entry, price);
    const unrealizedLeg = (currentLegPct / 100) * p.remainingNotional;
    const pnlUsd = p.partialRealizedPnlUsd + unrealizedLeg;
    const pnlPct = p.notional ? (pnlUsd / p.notional) * 100 : 0;

    unrealized += unrealizedLeg;
    open.push(enrichPositionFinancials({
      ...p,
      markPrice: Number(price.toFixed(6)),
      pnlPercent: Number(pnlPct.toFixed(4)),
      pnlUsd: Number(pnlUsd.toFixed(2))
    }));
  }

  state.openPositions = open;
  state.openCount = open.length;
  state.pendingEntries = Array.from(pendingEntries.values());
  state.pendingCount = state.pendingEntries.length;
  state.unrealizedPnl = Number(unrealized.toFixed(2));
  state.winRate = state.totalTrades > 0 ? Number(((state.wins / state.totalTrades) * 100).toFixed(2)) : 0;
  state.equity = Number((state.balance + state.unrealizedPnl).toFixed(2));
  state.totalReturnPercent = Number((((state.equity - STARTING_BALANCE) / STARTING_BALANCE) * 100).toFixed(2));
}

export async function processDemoTrading(snapshots) {
  const sourceSnapshots = getDemoSourceSnapshots(snapshots);
  const snapshotMap = buildSnapshotMap(sourceSnapshots);
  let llmDecisions = 0;
  let stateChanged = false;

  if (!DEMO_USE_PENDING_LIMIT && pendingEntries.size) {
    pendingEntries.clear();
    stateChanged = true;
  }
  dedupeFamiliesInMemory();
  if (prunePendingByPolicy()) stateChanged = true;
  if (maybeReleaseRiskPause()) stateChanged = true;
  await pruneOpenPositions(snapshotMap);
  if (stateChanged) persistDemoState();

  for (const snapshot of sourceSnapshots) {
    const existing = positions.get(key(snapshot.symbol));
    if (existing) {
      if (inferPositionMarketProviderId(existing) !== getSnapshotMarketProviderId(snapshot)) continue;
      const signal = snapshot?.intervals?.[existing.timeframe]?.signal;
      await evaluatePosition(snapshot, signal, existing);
      continue;
    }

    if (await tryActivatePending(snapshot)) continue;
  }

  const slots = Math.max(0, DEMO_MAX_OPEN_POSITIONS - positions.size);
  if (slots > 0) {
    const allowMarketFallback = allowIdleMarketEntry();
    const opportunities = [];
    for (const snapshot of sourceSnapshots) {
      if (!canOpen(snapshot.symbol)) continue;
      if (!hasLiquidity(snapshot)) continue;
      let candidates = candidatesFor(snapshot);
      if (!candidates.length && allowMarketFallback) {
        candidates = candidatesFor(snapshot, { relaxed: true });
      }
      if (!candidates.length) continue;

      const picked = await chooseTimeframe(snapshot.symbol, candidates);
      if (!picked) continue;
      if (!hasMtfConfluence(snapshot, picked)) continue;
      if (!passesEntryFilter(snapshot, picked)) continue;
      opportunities.push({
        snapshot,
        picked,
        rank: opportunityRank(snapshot, picked)
      });
    }

    opportunities.sort((a, b) => b.rank - a.rank);
    const handledSymbols = new Set();
    for (const item of opportunities) {
      if (positions.size >= DEMO_MAX_OPEN_POSITIONS) break;
      const { snapshot, picked } = item;
      if (handledSymbols.has(snapshot.symbol)) continue;
      handledSymbols.add(snapshot.symbol);
      if (!canOpen(snapshot.symbol)) continue;
      if (DEMO_USE_LLM_ENTRY && isLlmEnabled() && llmDecisions < DEMO_LLM_MAX_DECISIONS_PER_CYCLE) {
        const verdict = await decideLiveEntry({
          symbol: snapshot.symbol,
          timeframe: picked.timeframe,
          signal: picked.signal,
          indicators: picked.indicators
        });
        llmDecisions += 1;
        if (!verdict.approve) continue;
      }

      const marketPrice = Number(snapshot.price || picked.signal.entry || 0);
      const preferred = Number(picked.signal?.entryPlan?.preferredEntry || marketPrice);
      const limitType = picked.signal?.entryPlan?.type === 'PULLBACK_LIMIT';
      const gapPct = preferred && marketPrice ? (Math.abs(preferred - marketPrice) / marketPrice) * 100 : 0;

      if (DEMO_FORCE_LIMIT_ENTRY && !limitType && !allowMarketFallback) continue;
      if (
        DEMO_USE_PENDING_LIMIT &&
        limitType &&
        !shouldTriggerPending(picked.signal.recommendation, preferred, marketPrice) &&
        gapPct > DEMO_PENDING_NEAR_ENTRY_PCT &&
        !allowMarketFallback
      ) {
        upsertPending(snapshot, picked);
        continue;
      }

      const entryPrice = marketPrice;
      await createPosition(
        snapshot,
        picked.timeframe,
        picked.signal,
        entryPrice
      );
    }
  }

  recalc(snapshotMap);
  notifyProcessSummary({
    provider: MARKET_PROVIDER_LABEL,
    openCount: state.openCount,
    pendingCount: state.pendingCount,
    closedCount: state.closedPositions.length,
    totalTrades: state.totalTrades,
    balance: state.balance,
    equity: state.equity,
    realizedPnl: state.realizedPnl,
    unrealizedPnl: state.unrealizedPnl,
    winRate: state.winRate
  });
}

export async function closeDemoPosition(symbol, exitPrice = null, reason = 'manualClose') {
  const id = key(String(symbol || '').toUpperCase());
  const position = positions.get(id);
  if (!position) return null;

  const resolvedExit = Number(exitPrice || position.entry);
  const closed = await closePosition(position, resolvedExit, reason);
  if (!closed) return null;
  recalc(new Map());
  notifyProcessSummary({
    provider: MARKET_PROVIDER_LABEL,
    openCount: state.openCount,
    pendingCount: state.pendingCount,
    closedCount: state.closedPositions.length,
    totalTrades: state.totalTrades,
    balance: state.balance,
    equity: state.equity,
    realizedPnl: state.realizedPnl,
    unrealizedPnl: state.unrealizedPnl,
    winRate: state.winRate
  });
  persistDemoState();
  return getDemoState();
}

export function getDemoMarketSymbolSnapshot(symbol) {
  if (DEMO_MARKET_PROVIDER === 'bingx' || DEMO_MARKET_PROVIDER === 'hybrid') {
    const snapshot = getBingxDemoMarketSymbolSnapshot(symbol, { includeCandles: false });
    return snapshot
      ? withSnapshotProvider(snapshot, BINGX_MARKET_PROVIDER_ID, BINGX_MARKET_PROVIDER_LABEL)
      : null;
  }
  return null;
}

export function getDemoState() {
  const openPositions = state.openPositions.map((position) => enrichPositionFinancials(position));
  const closedPositions = state.closedPositions.map((position) =>
    enrichPositionFinancials(position, { closed: true })
  );
  const financials = buildFinancialSummary(openPositions, closedPositions);

  return {
    ...state,
    provider: {
      id: MARKET_PROVIDER_ID,
      marketData: MARKET_PROVIDER_LABEL,
      executionData: getExecutionProviderLabel(),
      executionEnabled: isExecutionEnabled(),
      rateData: FUNDING_RATE_LABEL,
      executionFeeRate: DEMO_EXECUTION_FEE_RATE,
      executionFeeRatePercent: Number((DEMO_EXECUTION_FEE_RATE * 100).toFixed(4)),
      fundingUpdatedAt: fundingRatesFetchedAt ? new Date(fundingRatesFetchedAt).toISOString() : null,
      executionStatus: getExecutionStatus()
    },
    openPositions,
    closedPositions,
    fees: financials,
    config: {
      startingBalance: STARTING_BALANCE,
      marginPerTrade: MARGIN_PER_TRADE,
      leverage: LEVERAGE,
      minConfidence: MIN_CONFIDENCE,
      timeframeOptions: DEMO_TIMEFRAME_OPTIONS,
      maxOpenPositions: DEMO_MAX_OPEN_POSITIONS,
      cooldownMinutes: DEMO_COOLDOWN_MINUTES,
      llmEntryEnabled: DEMO_USE_LLM_ENTRY,
      llmTimeframeEnabled: DEMO_USE_LLM_TIMEFRAME,
      usePendingLimit: DEMO_USE_PENDING_LIMIT,
      pendingNearEntryPct: DEMO_PENDING_NEAR_ENTRY_PCT,
      pendingMarketFallbackMinutes: DEMO_PENDING_MARKET_FALLBACK_MINUTES,
      idleMarketEntryMinutes: DEMO_IDLE_MARKET_ENTRY_MINUTES,
      minScoreDelta: DEMO_MIN_SCORE_DELTA,
      minRrTp1: DEMO_MIN_RR_TP1,
      minQuoteVolumeUsdt: DEMO_MIN_QUOTE_VOLUME_USDT,
      minQuoteVolumeUsdtBingx: DEMO_MIN_QUOTE_VOLUME_USDT_BINGX,
      requireMtfConfluence: DEMO_REQUIRE_MTF_CONFLUENCE,
      mtfMinConfidence: DEMO_MTF_MIN_CONFIDENCE,
      forceLimitEntry: DEMO_FORCE_LIMIT_ENTRY,
      autoPruneOpenPositions: DEMO_AUTO_PRUNE_OPEN_POSITIONS,
      riskPauseEnabled: DEMO_RISK_PAUSE_ENABLED,
      riskLookbackTrades: DEMO_RISK_LOOKBACK_TRADES,
      riskLookbackMinTrades: DEMO_RISK_LOOKBACK_MIN_TRADES,
      riskMinWinRate: DEMO_RISK_MIN_WIN_RATE,
      riskPauseMinutes: DEMO_RISK_PAUSE_MINUTES,
      riskConsecutiveStopLosses: DEMO_RISK_CONSECUTIVE_STOP_LOSSES,
      idleRiskResetMinutes: DEMO_IDLE_RISK_RESET_MINUTES,
      maxEntryRiskPct: DEMO_MAX_ENTRY_RISK_PCT,
      executionFeeRate: DEMO_EXECUTION_FEE_RATE,
      fundingRefreshMs: DEMO_FUNDING_REFRESH_MS,
      marketProvider: DEMO_MARKET_PROVIDER,
      entryFilter: ENTRY_FILTER,
      symbolBlockLossStreak: DEMO_SYMBOL_BLOCK_LOSS_STREAK,
      symbolBlockMinutes: DEMO_SYMBOL_BLOCK_MINUTES,
      statePath: DEMO_STATE_PATH,
      backupStatePath: DEMO_STATE_BACKUP_PATH
    },
    runtimeRisk: {
      riskPauseUntil: riskPauseUntil || null,
      riskPauseActive: isRiskPaused(),
      blockedFamilies: Array.from(familyBlockedUntil.entries())
        .filter(([, until]) => Number(until) > Date.now())
        .map(([family, until]) => ({ family, until }))
    }
  };
}

export function resetDemoState() {
  positions.clear();
  pendingEntries.clear();
  lastClosedAt.clear();
  familyLossStreak.clear();
  familyBlockedUntil.clear();
  riskPauseUntil = 0;

  state.balance = STARTING_BALANCE;
  state.equity = STARTING_BALANCE;
  state.realizedPnl = 0;
  state.unrealizedPnl = 0;
  state.totalReturnPercent = 0;
  state.wins = 0;
  state.losses = 0;
  state.totalTrades = 0;
  state.winRate = 0;
  state.openCount = 0;
  state.pendingCount = 0;
  state.openPositions = [];
  state.pendingEntries = [];
  state.closedPositions = [];
  persistDemoState();

  return getDemoState();
}

hydrateDemoState();
recalc(new Map());
maybeRefreshFundingRates(true);
persistDemoState();
setInterval(() => {
  persistDemoState();
}, DEMO_AUTOSAVE_MS);

process.on('SIGINT', () => {
  persistDemoState();
});
process.on('SIGTERM', () => {
  persistDemoState();
});
process.on('beforeExit', () => {
  persistDemoState();
});
