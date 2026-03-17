import './env.js';
import axios from 'axios';
import { computeIndicators, generateSignal } from './indicators/indicators.js';
import { decideTrialOpenClose, isLlmEnabled } from './llm.js';
import { RECOMMENDATION } from './utils/variables.js';

const FUTURES_REST = 'https://fapi.binance.com';
const TRIAL_LLM_MAX_DECISIONS = Number(process.env.TRIAL_LLM_MAX_DECISIONS || 80);

const toNumber = (v) => Number.parseFloat(v);

function normalizeCandle(raw) {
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

async function fetchCandles(symbol, timeframe, limit) {
  const response = await axios.get(`${FUTURES_REST}/fapi/v1/klines`, {
    params: { symbol, interval: timeframe, limit },
    timeout: 10000
  });
  return response.data.map(normalizeCandle);
}

function calcPnlPercent(side, entry, exit) {
  if (!entry || !exit) return 0;
  return side === RECOMMENDATION.long ? ((exit - entry) / entry) * 100 : ((entry - exit) / entry) * 100;
}

function simulate(signal, future, closePlan) {
  if (signal.recommendation === RECOMMENDATION.neutral || !signal.stopLoss || !signal.takeProfit?.tp1) {
    return { outcome: 'neutral', closeReason: 'neutral', closeTime: null, exit: null, pnlPercent: 0, tpHit: 0 };
  }

  const entry = signal.entry;
  const side = signal.recommendation;
  const stop = signal.stopLoss;
  const tp1 = signal.takeProfit.tp1;
  const tp2 = signal.takeProfit?.tp2;

  for (const c of future) {
    if (side === RECOMMENDATION.long) {
      if (c.low <= stop) {
        return { outcome: 'loss', closeReason: 'stopLoss', closeTime: c.closeTime, exit: stop, pnlPercent: calcPnlPercent(side, entry, stop), tpHit: 0 };
      }
      if (closePlan === 'tp2' && tp2 && c.high >= tp2) {
        return { outcome: 'win', closeReason: 'tp2', closeTime: c.closeTime, exit: tp2, pnlPercent: calcPnlPercent(side, entry, tp2), tpHit: 2 };
      }
      if (c.high >= tp1) {
        return { outcome: 'win', closeReason: 'tp1', closeTime: c.closeTime, exit: tp1, pnlPercent: calcPnlPercent(side, entry, tp1), tpHit: 1 };
      }
    }

    if (side === RECOMMENDATION.short) {
      if (c.high >= stop) {
        return { outcome: 'loss', closeReason: 'stopLoss', closeTime: c.closeTime, exit: stop, pnlPercent: calcPnlPercent(side, entry, stop), tpHit: 0 };
      }
      if (closePlan === 'tp2' && tp2 && c.low <= tp2) {
        return { outcome: 'win', closeReason: 'tp2', closeTime: c.closeTime, exit: tp2, pnlPercent: calcPnlPercent(side, entry, tp2), tpHit: 2 };
      }
      if (c.low <= tp1) {
        return { outcome: 'win', closeReason: 'tp1', closeTime: c.closeTime, exit: tp1, pnlPercent: calcPnlPercent(side, entry, tp1), tpHit: 1 };
      }
    }
  }

  const timeoutExit = future.at(-1)?.close ?? entry;
  return {
    outcome: 'open',
    closeReason: 'timeout',
    closeTime: future.at(-1)?.closeTime ?? null,
    exit: timeoutExit,
    pnlPercent: calcPnlPercent(side, entry, timeoutExit),
    tpHit: 0
  };
}

export async function runDemoTrial({ symbol, timeframe = '1h', candles = 500, lookahead = 8, llmMode = false }) {
  const all = await fetchCandles(symbol, timeframe, candles);
  const warmup = 90;
  const trades = [];
  let llmUsed = 0;

  for (let i = warmup; i < all.length - lookahead; i += 1) {
    const slice = all.slice(0, i + 1);
    const indicators = computeIndicators(slice);
    if (!indicators) continue;

    const signal = generateSignal(symbol, timeframe, all[i].close, indicators);
    const future = all.slice(i + 1, i + 1 + lookahead);

    if (signal.recommendation === RECOMMENDATION.neutral) continue;

    let open = true;
    let closePlan = 'tp1';
    let llmNote = null;

    if (llmMode && llmUsed < TRIAL_LLM_MAX_DECISIONS) {
      const decision = await decideTrialOpenClose({
        symbol,
        timeframe,
        signal,
        indicators,
        lookaheadCandles: lookahead
      });
      llmUsed += 1;
      open = decision.open;
      closePlan = decision.closePlan;
      llmNote = decision.note;
    }

    if (!open || closePlan === 'skip') {
      trades.push({
        openTime: all[i].closeTime,
        closeTime: null,
        side: signal.recommendation,
        entry: signal.entry,
        exit: null,
        outcome: 'skipped',
        closeReason: 'skipped',
        pnlPercent: 0,
        tpPointsOpened: 2,
        tpPointHit: 0,
        llmClosePlan: closePlan,
        llmNote
      });
      continue;
    }

    const result = simulate(signal, future, closePlan);

    trades.push({
      openTime: all[i].closeTime,
      closeTime: result.closeTime,
      side: signal.recommendation,
      entry: signal.entry,
      exit: result.exit,
      outcome: result.outcome,
      closeReason: result.closeReason,
      pnlPercent: Number(result.pnlPercent.toFixed(4)),
      tpPointsOpened: 2,
      tpPointHit: result.tpHit,
      llmClosePlan: closePlan,
      llmNote
    });
  }

  const tradable = trades.filter((t) => t.outcome !== 'skipped');
  const wins = tradable.filter((t) => t.outcome === 'win').length;
  const losses = tradable.filter((t) => t.outcome === 'loss').length;
  const open = tradable.filter((t) => t.outcome === 'open').length;
  const skipped = trades.filter((t) => t.outcome === 'skipped').length;
  const resolved = wins + losses;

  const totalPnlPercent = trades.reduce((sum, t) => sum + (t.pnlPercent || 0), 0);
  const grossGainPercent = trades.filter((t) => t.pnlPercent > 0).reduce((s, t) => s + t.pnlPercent, 0);
  const grossLossPercent = trades.filter((t) => t.pnlPercent < 0).reduce((s, t) => s + t.pnlPercent, 0);

  return {
    symbol,
    timeframe,
    source: 'futures',
    llmMode: llmMode && isLlmEnabled(),
    llmDecisionsUsed: llmUsed,
    lookaheadCandles: lookahead,
    candlesAnalyzed: trades.length,
    stats: {
      signals: trades.length,
      wins,
      losses,
      open,
      skipped,
      neutral: 0,
      winRate: Number((resolved > 0 ? (wins / resolved) * 100 : 0).toFixed(2)),
      tp1Hits: trades.filter((t) => t.tpPointHit === 1).length,
      tp2Hits: trades.filter((t) => t.tpPointHit === 2).length,
      totalPnlPercent: Number(totalPnlPercent.toFixed(2)),
      grossGainPercent: Number(grossGainPercent.toFixed(2)),
      grossLossPercent: Number(grossLossPercent.toFixed(2))
    },
    trades: trades.slice(-150),
    recent: trades.slice(-20)
  };
}
