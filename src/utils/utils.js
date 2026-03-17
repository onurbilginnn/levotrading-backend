import { SNAPSHOT_CANDLES_LIMIT, INTERVALS } from './variables.js';

export const toNumber = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

export const normalizeCandle = raw => {
  return {
    openTime: Number(raw[0]),
    open: toNumber(raw[1]),
    high: toNumber(raw[2]),
    low: toNumber(raw[3]),
    close: toNumber(raw[4]),
    volume: toNumber(raw[5]),
    closeTime: Number(raw[6])
  };
}

export const createIntervalObject = (intervals, defaultValue) => {
    return intervals.reduce((obj, interval) => {
        obj[interval] = defaultValue;
        return obj;
    }, {});
}

const areIntervalsRequired = (intervals, state, min_candles_ready) => intervals.every(interval => (state.candlesByInterval[interval] || []).length >= min_candles_ready);

export const isWarm = (state, requiredIntervals, min_candles_ready) => {
  if (!requiredIntervals.length) return true;
  return areIntervalsRequired(requiredIntervals, state, min_candles_ready);
}

export async function runConcurrently(items, limit, worker) {
  const queue = [...items];
  const workers = Array.from({ length: Math.max(1, limit) }).map(async () => {
    while (queue.length) {
      const item = queue.shift();
      if (!item) break;
      await worker(item);
    }
  });
  await Promise.allSettled(workers);
}

export const makeEnsureSymbol = (store, defaultStateFn) => (symbol) => {
  if (!store.has(symbol)) {
    store.set(symbol, defaultStateFn(symbol));
  }
  return store.get(symbol);
}

export const snapshotOf = (state, options = {}) => {
  const includeCandles = Boolean(options.includeCandles);
  const base = INTERVALS[0];
  const candleObject =  includeCandles ? INTERVALS.reduce((obj, interval) => {
      obj[interval] = state.candlesByInterval[interval].slice(-SNAPSHOT_CANDLES_LIMIT);
      return obj;
   }, {}) : createIntervalObject(INTERVALS, []);
  const intervals = INTERVALS.reduce((obj, interval) => {
    obj[interval] = {
      indicators: state.indicatorsByInterval[interval],
      signal: state.signalsByInterval[interval],
      candles: candleObject[interval]
    }
    return obj;
  }, {});
  
  return {
    symbol: state.symbol,
    source: state.source,
    price: state.price,
    dayChangePercent: state.dayChangePercent,
    volume: state.volume,
    quoteVolume: state.quoteVolume,
    warmupStatus: state.warmupStatus,
    indicators: state.indicatorsByInterval[base],
    signal: state.signalsByInterval[base],
    candles: candleObject[base],
    intervals,
    updatedAt: state.updatedAt
  };
}