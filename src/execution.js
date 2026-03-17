import './env.js';
import axios from 'axios';
import crypto from 'node:crypto';
import { getBingxContracts } from './bingx/bingx.js';

const EXECUTION_PROVIDER = String(process.env.EXECUTION_PROVIDER || 'demo').trim().toLowerCase();
const BINGX_EXECUTION_ENABLED =
  String(process.env.BINGX_EXECUTION_ENABLED || 'false').toLowerCase() === 'true';
const BINGX_API_BASE_URL = String(process.env.BINGX_API_BASE_URL || 'https://open-api.bingx.com').trim();
const BINGX_API_KEY = String(process.env.BINGX_API_KEY || '').trim();
const BINGX_API_SECRET = String(process.env.BINGX_API_SECRET || '').trim();
const BINGX_RECV_WINDOW = Math.max(1000, Number(process.env.BINGX_RECV_WINDOW || 5000));
const BINGX_MARGIN_TYPE = String(process.env.BINGX_MARGIN_TYPE || 'ISOLATED').trim().toUpperCase();
const BINGX_ENABLE_HEDGE_MODE =
  String(process.env.BINGX_ENABLE_HEDGE_MODE || 'true').toLowerCase() === 'true';

const INTERNAL_PROVIDER_ID = 'internal-demo';
const INTERNAL_PROVIDER_LABEL = 'Internal Demo';
const BINGX_PROVIDER_ID = 'bingx-futures';
const BINGX_PROVIDER_LABEL = 'BingX Futures';

const status = {
  enabled: false,
  providerId: INTERNAL_PROVIDER_ID,
  providerLabel: INTERNAL_PROVIDER_LABEL,
  configIssue: '',
  lastSuccessAt: null,
  lastErrorAt: null,
  lastError: ''
};

let hedgeModeEnsured = false;
const marginSetupCache = new Set();
const leverageSetupCache = new Set();
let contractMapPromise = null;

function markError(error) {
  const message =
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error?.message ||
    'Execution request failed';
  status.lastErrorAt = new Date().toISOString();
  status.lastError = message;
  return new Error(message);
}

function markSuccess() {
  status.lastSuccessAt = new Date().toISOString();
  status.lastError = '';
}

function evaluateEnabled() {
  if (EXECUTION_PROVIDER !== 'bingx' || !BINGX_EXECUTION_ENABLED) {
    status.enabled = false;
    status.providerId = INTERNAL_PROVIDER_ID;
    status.providerLabel = INTERNAL_PROVIDER_LABEL;
    status.configIssue = EXECUTION_PROVIDER === 'bingx' ? 'BINGX_EXECUTION_ENABLED is false' : '';
    return false;
  }

  status.providerId = BINGX_PROVIDER_ID;
  status.providerLabel = BINGX_PROVIDER_LABEL;

  if (!BINGX_API_KEY) {
    status.enabled = false;
    status.configIssue = 'BINGX_API_KEY is missing';
    return false;
  }

  if (!BINGX_API_SECRET) {
    status.enabled = false;
    status.configIssue = 'BINGX_API_SECRET is missing';
    return false;
  }

  status.enabled = true;
  status.configIssue = '';
  return true;
}

function serializeParams(params = {}) {
  const searchParams = new URLSearchParams();
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'boolean') {
      searchParams.set(key, value ? 'true' : 'false');
      continue;
    }
    searchParams.set(key, String(value));
  }
  return searchParams.toString();
}

function signQuery(query) {
  return crypto.createHmac('sha256', BINGX_API_SECRET).update(query).digest('hex');
}

function shouldIgnoreSetupError(error) {
  const message = String(error?.message || '').toLowerCase();
  return (
    message.includes('same') ||
    message.includes('already') ||
    message.includes('position side is same') ||
    message.includes('margin type is same')
  );
}

async function signedRequest(method, path, params = {}) {
  if (!evaluateEnabled()) {
    throw new Error(status.configIssue || 'BingX execution is disabled');
  }

  const query = serializeParams({
    ...params,
    recvWindow: BINGX_RECV_WINDOW,
    timestamp: Date.now()
  });
  const signature = signQuery(query);
  const url = `${BINGX_API_BASE_URL}${path}?${query}&signature=${signature}`;

  try {
    const response = await axios({
      method,
      url,
      timeout: 12000,
      headers: {
        'X-BX-APIKEY': BINGX_API_KEY,
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    });
    const payload = response?.data || {};
    if (Number(payload.code) !== 0) {
      throw new Error(payload.msg || payload.message || 'BingX trade request failed');
    }
    markSuccess();
    return payload.data ?? null;
  } catch (error) {
    throw markError(error);
  }
}

async function getContractMap() {
  if (!contractMapPromise) {
    contractMapPromise = getBingxContracts().then((contracts) => {
      const next = new Map();
      for (const contract of contracts) next.set(contract.localSymbol, contract);
      return next;
    });
  }
  return contractMapPromise;
}

function roundDown(value, precision = 0) {
  const safePrecision = Math.max(0, Number(precision || 0));
  const factor = 10 ** safePrecision;
  return Math.floor(Number(value || 0) * factor) / factor;
}

function toExecutionSide(side) {
  return side === 'LONG' ? 'BUY' : 'SELL';
}

function toReduceSide(side) {
  return side === 'LONG' ? 'SELL' : 'BUY';
}

function parseOrderId(payload) {
  return (
    payload?.order?.orderId ||
    payload?.orderId ||
    payload?.data?.orderId ||
    payload?.id ||
    null
  );
}

async function ensureHedgeMode() {
  if (!BINGX_ENABLE_HEDGE_MODE || hedgeModeEnsured) return;
  try {
    await signedRequest('POST', '/openApi/swap/v1/trade/positionSide/dual', {
      dualSidePosition: true
    });
  } catch (error) {
    if (!shouldIgnoreSetupError(error)) throw error;
  }
  hedgeModeEnsured = true;
}

async function ensureMarginType(exchangeSymbol) {
  const cacheKey = `${exchangeSymbol}:${BINGX_MARGIN_TYPE}`;
  if (marginSetupCache.has(cacheKey)) return;
  try {
    await signedRequest('POST', '/openApi/swap/v2/trade/marginType', {
      symbol: exchangeSymbol,
      marginType: BINGX_MARGIN_TYPE
    });
  } catch (error) {
    if (!shouldIgnoreSetupError(error)) throw error;
  }
  marginSetupCache.add(cacheKey);
}

async function ensureLeverage(exchangeSymbol, side, leverage) {
  const cacheKey = `${exchangeSymbol}:${side}:${leverage}`;
  if (leverageSetupCache.has(cacheKey)) return;
  try {
    await signedRequest('POST', '/openApi/swap/v2/trade/leverage', {
      symbol: exchangeSymbol,
      side,
      leverage
    });
  } catch (error) {
    if (!shouldIgnoreSetupError(error)) throw error;
  }
  leverageSetupCache.add(cacheKey);
}

async function prepareContract(localSymbol) {
  const contracts = await getContractMap();
  return contracts.get(String(localSymbol || '').toUpperCase()) || null;
}

export function isExecutionEnabled() {
  return evaluateEnabled();
}

export function getExecutionProviderLabel() {
  evaluateEnabled();
  return status.providerLabel;
}

export async function getExecutionSymbolSet() {
  const contracts = await getContractMap();
  return new Set(contracts.keys());
}

export async function canExecuteSymbol(symbol) {
  const contract = await prepareContract(symbol);
  return Boolean(contract);
}

export function getExecutionStatus() {
  evaluateEnabled();
  return {
    ...status,
    configuredProvider: EXECUTION_PROVIDER || 'demo',
    marginType: BINGX_MARGIN_TYPE,
    hedgeMode: BINGX_ENABLE_HEDGE_MODE
  };
}

export async function executeEntryOrder({ symbol, side, leverage, notional, entryPrice }) {
  const contract = await prepareContract(symbol);
  if (!contract) throw new Error(`BingX contract not found for ${symbol}`);

  await ensureHedgeMode();
  await ensureMarginType(contract.symbol);
  await ensureLeverage(contract.symbol, side, leverage);

  const rawQuantity = Number(notional || 0) / Number(entryPrice || 0);
  const quantity = roundDown(rawQuantity, contract.quantityPrecision);
  if (!quantity) throw new Error(`Calculated BingX quantity is zero for ${symbol}`);
  if (contract.tradeMinQuantity && quantity < contract.tradeMinQuantity) {
    throw new Error(`BingX quantity ${quantity} below minimum ${contract.tradeMinQuantity} for ${symbol}`);
  }
  if (contract.tradeMinUSDT && quantity * Number(entryPrice || 0) < contract.tradeMinUSDT) {
    throw new Error(`BingX order value below minimum ${contract.tradeMinUSDT} USDT for ${symbol}`);
  }

  const data = await signedRequest('POST', '/openApi/swap/v2/trade/order', {
    symbol: contract.symbol,
    side: toExecutionSide(side),
    positionSide: side,
    type: 'MARKET',
    quantity
  });

  return {
    providerId: BINGX_PROVIDER_ID,
    providerLabel: BINGX_PROVIDER_LABEL,
    executionMode: 'BINGX_MIRROR',
    exchangeSymbol: contract.symbol,
    quantity,
    quantityPrecision: Number(contract.quantityPrecision || 0),
    orderId: parseOrderId(data),
    raw: data
  };
}

export async function executeReduceOnlyExit(position, fraction = 1) {
  if (!position?.executionMode || position.executionMode !== 'BINGX_MIRROR') {
    return {
      providerLabel: position?.provider || INTERNAL_PROVIDER_LABEL,
      orderId: null,
      remainingQuantity: position?.executionRemainingQuantity ?? null,
      skipped: true
    };
  }

  const contract = await prepareContract(position.symbol);
  if (!contract) throw new Error(`BingX contract not found for ${position.symbol}`);

  const currentQty = Number(position.executionRemainingQuantity || position.executionQuantity || 0);
  if (!currentQty) {
    return {
      providerLabel: BINGX_PROVIDER_LABEL,
      orderId: null,
      remainingQuantity: 0,
      skipped: true
    };
  }

  const closeAll = fraction >= 1;
  const closeQty = closeAll
    ? currentQty
    : roundDown(currentQty * Math.max(0, Math.min(1, Number(fraction || 0))), contract.quantityPrecision);

  if (!closeQty) {
    return {
      providerLabel: BINGX_PROVIDER_LABEL,
      orderId: null,
      remainingQuantity: currentQty,
      skipped: true
    };
  }

  const data = await signedRequest('POST', '/openApi/swap/v2/trade/order', {
    symbol: contract.symbol,
    side: toReduceSide(position.side),
    positionSide: position.side,
    type: 'MARKET',
    quantity: closeQty,
    reduceOnly: true
  });

  const remainingQuantity = Math.max(
    0,
    roundDown(currentQty - closeQty + Number.EPSILON, contract.quantityPrecision)
  );

  return {
    providerLabel: BINGX_PROVIDER_LABEL,
    orderId: parseOrderId(data),
    closedQuantity: closeQty,
    remainingQuantity,
    raw: data,
    skipped: false
  };
}
