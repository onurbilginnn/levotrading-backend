const INTERVALS = ['15m', '1h', '4h'];
const INTERVALS_MS = INTERVALS.reduce((acc, interval) => {
    const unit = interval.slice(-1);
    const value = parseInt(interval.slice(0, -1));
    let multiplier;
    switch (unit) {
        case 'm':  multiplier = 60 * 1000; break;
        case 'h':  multiplier = 60 * 60 * 1000; break;
        case 'd':  multiplier = 24 * 60 * 60 * 1000; break;
        default:   throw new Error(`Unsupported interval unit: ${unit}`);
    }
    acc[interval] = value * multiplier;
    return acc;
}, {});
const SOURCES = {
    futures: 'futures',
    'bingx-swap': 'bingx-swap',
};
const WARMUP_STATUS = {
    cold: 'cold',
    warming: 'warming',
    ready: 'ready'
};
const SNAPSHOT_CANDLES_LIMIT = Math.max(20, Number(process.env.SNAPSHOT_CANDLES_LIMIT || 80));
const MIN_CANDLES_READY = 80;
const MAX_CANDLES = Math.max(90, Number(process.env.MAX_CANDLES_PER_INTERVAL || 180));
const INITIAL_CANDLE_LIMIT = Math.max(90, Number(process.env.INITIAL_CANDLE_LIMIT || 120));
const BACKGROUND_WARMUP_CONCURRENCY = Math.max(1, Number(process.env.BACKGROUND_WARMUP_CONCURRENCY || 4));
const BACKGROUND_WARMUP_DELAY_MS = Math.max(0, Number(process.env.BACKGROUND_WARMUP_DELAY_MS || 250));
const RECOMMENDATION = {
    long: 'LONG',
    short: 'SHORT',
    neutral: 'NEUTRAL'
};

const MARKET_REGIME = {
    trending: 'TRENDING',
    ranging: 'RANGING'
}

const TREND_BIAS = {
    bullish: 'BULLISH',
    bearish: 'BEARISH',
    mixed: 'MIXED'
}

export {
  INTERVALS,
  INTERVALS_MS,
  SOURCES,
  WARMUP_STATUS,
  SNAPSHOT_CANDLES_LIMIT,
  MIN_CANDLES_READY,
  MAX_CANDLES,
  INITIAL_CANDLE_LIMIT,
  BACKGROUND_WARMUP_CONCURRENCY,
  BACKGROUND_WARMUP_DELAY_MS,
  RECOMMENDATION,
  MARKET_REGIME,
  TREND_BIAS
};