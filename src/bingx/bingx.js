import axios from 'axios';
import { toNumber } from '../utils/utils.js';
import { BINGX_BASE_URL, CACHE_TTL_MS, CONTRACTS_CACHE_TTL_MS, OPENAPI_QUOTE_BASE_URL } from './variables.js';

const cache = new Map();
const inFlight = new Map();
let contractsCache = null;
let contractsFetchedAt = 0;
let contractsInFlight = null;

export function normalizeSymbol(symbol) {
  const raw = String(symbol || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw.includes('-')) return raw;
  if (raw.endsWith('USDT')) return `${raw.slice(0, -4)}-USDT`;
  return raw;
}

export function toLocalSymbol(symbol) {
  return String(symbol || '').trim().toUpperCase().replace(/-/g, '');
}

function unwrap(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (Number(payload.code) !== 0) {
    const reason = payload.msg || payload.message || 'BingX request failed';
    throw new Error(reason);
  }
  return payload.data ?? null;
}

async function request(path, symbol) {
  const response = await axios.get(`${BINGX_BASE_URL}${path}`, {
    params: symbol ? { symbol } : undefined,
    timeout: 12000
  });
  return unwrap(response.data);
}

function normalizeBookTicker(data) {
  const book = data?.book_ticker || data || {};
  return {
    bidPrice: toNumber(book.bid_price ?? book.bidPrice),
    bidQty: toNumber(book.bid_qty ?? book.bidQty),
    askPrice: toNumber(book.ask_price ?? book.askPrice),
    askQty: toNumber(book.ask_qty ?? book.askQty),
    updatedAt: book.time ? new Date(Number(book.time)).toISOString() : null
  };
}

function shapeMetrics(symbol, ticker, premium, openInterest, bookTicker) {
  const lastPrice = toNumber(ticker?.lastPrice);
  const bidPrice = bookTicker.bidPrice ?? toNumber(ticker?.bidPrice);
  const askPrice = bookTicker.askPrice ?? toNumber(ticker?.askPrice);
  const spread = bidPrice !== null && askPrice !== null ? askPrice - bidPrice : null;
  const spreadBps =
    spread !== null && lastPrice
      ? Number(((spread / lastPrice) * 10000).toFixed(2))
      : null;

  return {
    provider: {
      id: 'bingx-swap',
      label: 'BingX Perpetual',
      symbol
    },
    symbol,
    lastPrice,
    markPrice: toNumber(premium?.markPrice),
    indexPrice: toNumber(premium?.indexPrice),
    priceChange: toNumber(ticker?.priceChange),
    priceChangePercent: toNumber(ticker?.priceChangePercent),
    bidPrice,
    askPrice,
    bidQty: bookTicker.bidQty,
    askQty: bookTicker.askQty,
    spread,
    spreadBps,
    volume: toNumber(ticker?.volume),
    quoteVolume: toNumber(ticker?.quoteVolume),
    highPrice: toNumber(ticker?.highPrice),
    lowPrice: toNumber(ticker?.lowPrice),
    openInterest: toNumber(openInterest?.openInterest),
    fundingRate: toNumber(premium?.lastFundingRate),
    nextFundingAt: premium?.nextFundingTime ? new Date(Number(premium.nextFundingTime)).toISOString() : null,
    updatedAt: new Date().toISOString()
  };
}

async function fetchMetrics(symbol) {
  const [ticker, premium, openInterest, bookTicker] = await Promise.all([
    request(`${OPENAPI_QUOTE_BASE_URL}/ticker`, symbol),
    request(`${OPENAPI_QUOTE_BASE_URL}/premiumIndex`, symbol),
    request(`${OPENAPI_QUOTE_BASE_URL}/openInterest`, symbol),
    request(`${OPENAPI_QUOTE_BASE_URL}/bookTicker`, symbol)
  ]);

  return shapeMetrics(symbol, ticker, premium, openInterest, normalizeBookTicker(bookTicker));
}

async function fetchContracts() {
  const data = await request(`${OPENAPI_QUOTE_BASE_URL}/contracts`);
  const rows = Array.isArray(data) ? data : [];

  return rows
    .filter((row) => {
      const isUsdt = String(row?.currency || '').toUpperCase() === 'USDT';
      const isActive = Number(row?.status) === 1;
      const apiOpen = String(row?.apiStateOpen || '').toLowerCase() === 'true';
      return isUsdt && isActive && apiOpen;
    })
    .map((row) => ({
      symbol: String(row.symbol || '').toUpperCase(),
      localSymbol: toLocalSymbol(row.symbol),
      asset: String(row.asset || '').toUpperCase(),
      displayName: String(row.displayName || row.symbol || '').toUpperCase(),
      launchTime: row?.launchTime ? new Date(Number(row.launchTime)).toISOString() : null,
      makerFeeRate: toNumber(row?.makerFeeRate),
      takerFeeRate: toNumber(row?.takerFeeRate ?? row?.feeRate),
      tradeMinQuantity: toNumber(row?.tradeMinQuantity),
      tradeMinUSDT: toNumber(row?.tradeMinUSDT),
      pricePrecision: toNumber(row?.pricePrecision),
      quantityPrecision: toNumber(row?.quantityPrecision)
    }))
    .filter((row) => row.localSymbol.endsWith('USDT'))
    .sort((a, b) => a.localSymbol.localeCompare(b.localSymbol));
}

export async function getBingxMetrics(symbolInput) {
  const symbol = normalizeSymbol(symbolInput);
  if (!symbol || !symbol.endsWith('-USDT')) {
    throw new Error('Unsupported BingX symbol');
  }

  const cached = cache.get(symbol);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  if (inFlight.has(symbol)) return inFlight.get(symbol);

  const job = fetchMetrics(symbol)
    .then((data) => {
      cache.set(symbol, { data, fetchedAt: Date.now() });
      return data;
    })
    .finally(() => {
      inFlight.delete(symbol);
    });

  inFlight.set(symbol, job);
  return job;
}

export async function getBingxContracts() {
  if (contractsCache && Date.now() - contractsFetchedAt < CONTRACTS_CACHE_TTL_MS) {
    return contractsCache;
  }

  if (contractsInFlight) return contractsInFlight;

  contractsInFlight = fetchContracts()
    .then((data) => {
      contractsCache = data;
      contractsFetchedAt = Date.now();
      return data;
    })
    .finally(() => {
      contractsInFlight = null;
    });

  return contractsInFlight;
}

export async function getBingxSymbols() {
  const contracts = await getBingxContracts();
  return contracts.map((row) => row.localSymbol);
}
