export { MAX_CANDLES, MIN_CANDLES_READY, INITIAL_CANDLE_LIMIT, BACKGROUND_WARMUP_CONCURRENCY, BACKGROUND_WARMUP_DELAY_MS } from '../utils/variables.js';

const FUTURES_REST = 'https://fapi.binance.com';
const FUTURES_STREAM = 'wss://fstream.binance.com/stream?streams=';
const PRELOAD_SYMBOL_LIMIT = Number(process.env.PRELOAD_SYMBOL_LIMIT || 60);
const STREAMS_PER_CONNECTION = Number(process.env.STREAMS_PER_CONNECTION || 180);
const BACKGROUND_WARMUP_ENABLED =
  String(process.env.BACKGROUND_WARMUP_ENABLED || 'true').toLowerCase() === 'true';
const LLM_MIN_INTERVAL_MS = Number(process.env.LLM_MIN_INTERVAL_MS || 180000);
const LLM_EXPLANATION_ENABLED =
  String(process.env.LLM_EXPLANATION_ENABLED || 'false').toLowerCase() === 'true';

export {
  FUTURES_REST,
  FUTURES_STREAM,
  PRELOAD_SYMBOL_LIMIT,
  STREAMS_PER_CONNECTION,
  BACKGROUND_WARMUP_ENABLED,
  LLM_MIN_INTERVAL_MS,
  LLM_EXPLANATION_ENABLED
};