import { INTERVALS } from '../utils/variables.js';

export { MAX_CANDLES, MIN_CANDLES_READY, INITIAL_CANDLE_LIMIT, BACKGROUND_WARMUP_CONCURRENCY, BACKGROUND_WARMUP_DELAY_MS } from '../utils/variables.js';

const BINGX_BASE_URL = 'https://open-api.bingx.com';
const SCAN_INTERVALS = Array.from(
  new Set(
    (process.env.DEMO_TIMEFRAME_OPTIONS || '4h')
      .split(',')
      .map((value) => value.trim())
      .filter((value) => INTERVALS.includes(value))
  )
);
const PRELOAD_SYMBOL_LIMIT = Math.max(10, Number(process.env.PRELOAD_SYMBOL_LIMIT || 20));
const TICKER_REFRESH_MS = Math.max(5000, Number(process.env.BINGX_TICKER_REFRESH_MS || 10000));
const PREMIUM_REFRESH_MS = Math.max(15000, Number(process.env.BINGX_PREMIUM_REFRESH_MS || 60000));
const CANDLE_REFRESH_MS = {
  '15m': Math.max(30000, Number(process.env.BINGX_15M_REFRESH_MS || 60000)),
  '1h': Math.max(60000, Number(process.env.BINGX_1H_REFRESH_MS || 180000)),
  '4h': Math.max(120000, Number(process.env.BINGX_4H_REFRESH_MS || 300000))
};
const CACHE_TTL_MS = Math.max(5000, Number(process.env.BINGX_CACHE_TTL_MS || 15000));
const CONTRACTS_CACHE_TTL_MS = Math.max(300000, Number(process.env.BINGX_CONTRACTS_CACHE_TTL_MS || 1800000));
const OPENAPI_QUOTE_BASE_URL = '/openApi/swap/v2/quote';

export {
  BINGX_BASE_URL,
  SCAN_INTERVALS,
  PRELOAD_SYMBOL_LIMIT,
  TICKER_REFRESH_MS,
  PREMIUM_REFRESH_MS,
  CANDLE_REFRESH_MS,
  CACHE_TTL_MS,
  CONTRACTS_CACHE_TTL_MS,
  OPENAPI_QUOTE_BASE_URL
};