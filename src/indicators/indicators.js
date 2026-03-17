import "../env.js";
import { TRADE_SIDE_MODE } from "./variables.js";
import {
  areIndicatorsValid,
  calculateAllIndicators,
  calculateIndicators,
  calculateMarkingPoints,
  round,
  calculateBooleans,
  calculateScores,
  qualifyRecommendation,
  findAlignment
} from "./utils.js";
import {
  MARKET_REGIME,
  RECOMMENDATION,
  TREND_BIAS,
} from "../utils/variables.js";

export function computeIndicators(candles) {
  if (!candles || candles.length < 80) return null;

  const markPoints = calculateMarkingPoints(candles);
  const allIndicators = calculateIndicators(markPoints);

  if (!areIndicatorsValid(allIndicators)) {
    return null;
  }
  return calculateAllIndicators(candles, allIndicators, markPoints);
}

export function generateSignal(symbol, timeframe, price, indicators) {
  if (!indicators || price === null || price === undefined) {
    return {
      symbol,
      timeframe,
      recommendation: RECOMMENDATION.neutral,
      confidence: 0,
      reason: "Insufficient data.",
      llmReason: null,
      diagnostics: null,
      entryPlan: null,
      entry: null,
      stopLoss: null,
      takeProfit: { tp1: null, tp2: null },
      timestamp: new Date().toISOString(),
    };
  }

  const vwap20 = Number(indicators.vwap20 || price);
  const donchUpper = Number(indicators.donchian20?.upper || price);
  const donchLower = Number(indicators.donchian20?.lower || price);
  const donchMid = Number(indicators.donchian20?.mid || price);
  const donchWidthPct = Number(indicators.donchian20?.widthPct || 0);

  const {
    priceAboveVwap,
    priceBelowVwap,
    donchBiasLong,
    donchBiasShort,
    breakdownShort,
    breakoutLong,
    bullishStack,
    bearishStack,
    macdBear,
    macdBull,
    adxStrong,
    volatilityOk,
    volumeOk,
    volumeWeak,
  } = calculateBooleans(indicators, {
    price,
    vwap20,
    donchMid,
    donchUpper,
    donchLower,
  });

  const marketRegime =
    adxStrong && donchWidthPct >= 0.6 && volatilityOk
      ? MARKET_REGIME.trending
      : MARKET_REGIME.ranging;

  const { longScore, shortScore, drivers } = calculateScores({
    bullishStack,
    bearishStack,
    price,
    indicators,
    macdBull,
    macdBear,
    adxStrong,
    priceAboveVwap,
    priceBelowVwap,
    donchBiasLong,
    donchBiasShort,
    breakoutLong,
    breakdownShort,
    volumeOk,
  });

  const scoreDelta = longScore - shortScore;
  const trendBias = bullishStack
    ? TREND_BIAS.bullish
    : bearishStack
      ? TREND_BIAS.bearish
      : TREND_BIAS.mixed;

  let recommendation = RECOMMENDATION.neutral;
  if (scoreDelta >= 3.0 && longScore >= 9.6)
    recommendation = RECOMMENDATION.long;
  if (scoreDelta <= -3.0 && shortScore >= 9.6)
    recommendation = RECOMMENDATION.short;

  const { longAligned, shortAligned } = findAlignment({
    indicators,
    bullishStack,
    bearishStack,
    macdBull,
    macdBear,
    priceBelowVwap,
    donchBiasShort,
    price,
    priceAboveVwap,
    donchBiasLong,
  });
  let qualified, rejectionReasons = [];
  ({ recommendation, qualified, rejectionReasons } = qualifyRecommendation(recommendation, {
    longAligned, shortAligned, marketRegime, volatilityOk, volumeWeak,
    indicators, price, donchUpper, donchLower, tradeSideMode: TRADE_SIDE_MODE
  }));

  const atr = indicators.atr14;
  const entry = round(price);
  const minRiskPct = 0.005;
  const maxRiskPct = 0.022;
  let stopLoss = null;
  let tp1 = null;
  let tp2 = null;
  let entryPlan = null;

  if (recommendation === RECOMMENDATION.long) {
    const support = Math.min(
      indicators.ema21,
      indicators.ema34,
      indicators.sma20,
      donchMid,
    );
    let risk = Math.max(atr * 0.8, entry - support + atr * 0.2);
    risk = Math.min(Math.max(risk, entry * minRiskPct), entry * maxRiskPct);
    stopLoss = round(entry - risk);
    tp1 = round(entry + risk * 1.2);
    tp2 = round(entry + risk * 2.0);
    const preferred = round(
      Math.max(
        indicators.ema21,
        indicators.vwap20 || indicators.ema21,
        entry - atr * 0.45,
      ),
    );
    entryPlan = {
      type: preferred < entry ? "PULLBACK_LIMIT" : "MARKET",
      preferredEntry: preferred,
      triggerRule: preferred < entry ? "price <= preferredEntry" : "enter_now",
      maxChasePercent: 0.15,
    };
  }

  if (recommendation === RECOMMENDATION.short) {
    const resistance = Math.max(
      indicators.ema21,
      indicators.ema34,
      indicators.sma20,
      donchMid,
    );
    let risk = Math.max(atr * 0.8, resistance - entry + atr * 0.2);
    risk = Math.min(Math.max(risk, entry * minRiskPct), entry * maxRiskPct);
    stopLoss = round(entry + risk);
    tp1 = round(entry - risk * 1.2);
    tp2 = round(entry - risk * 2.0);
    const preferred = round(
      Math.min(
        indicators.ema21,
        indicators.vwap20 || indicators.ema21,
        entry + atr * 0.45,
      ),
    );
    entryPlan = {
      type: preferred > entry ? "PULLBACK_LIMIT" : "MARKET",
      preferredEntry: preferred,
      triggerRule: preferred > entry ? "price >= preferredEntry" : "enter_now",
      maxChasePercent: 0.15,
    };
  }

  const risk = stopLoss && entry ? Math.abs(entry - stopLoss) : null;
  const rewardTp1 = tp1 && entry ? Math.abs(tp1 - entry) : null;
  const rewardTp2 = tp2 && entry ? Math.abs(tp2 - entry) : null;
  const rrTp1 = risk && rewardTp1 ? rewardTp1 / risk : null;
  const rrTp2 = risk && rewardTp2 ? rewardTp2 / risk : null;

  if (
    recommendation !== RECOMMENDATION.neutral &&
    (rrTp1 === null || rrTp1 < 1.15)
  ) {
    recommendation = RECOMMENDATION.neutral;
    qualified = false;
    rejectionReasons.push("Risk/reward to TP1 below strict threshold.");
  }

  const rawConfidence = Math.min(
    98,
    Math.max(
      45,
      42 +
        Math.abs(scoreDelta) * 7 +
        (adxStrong ? 7 : 0) +
        (volumeOk ? 5 : 0) +
        (trendBias !== TREND_BIAS.mixed ? 9 : 0) +
        (marketRegime === MARKET_REGIME.trending ? 5 : 0),
    ),
  );
  const confidence =
    recommendation === RECOMMENDATION.neutral ? 42 : Math.round(rawConfidence);
  const reason =
    recommendation === RECOMMENDATION.neutral
      ? `Neutral. ${rejectionReasons.join(" ") || "No high-quality setup."}`
      : `Bias ${recommendation}. ${drivers.join(", ")}.`;

  return {
    symbol,
    timeframe,
    recommendation,
    confidence,
    reason,
    llmReason: null,
    diagnostics: {
      longScore: round(longScore, 2),
      shortScore: round(shortScore, 2),
      scoreDelta: round(scoreDelta, 2),
      trendBias,
      marketRegime,
      indicatorSet: "core_trend_vwap_donchian",
      sideMode: TRADE_SIDE_MODE,
      adxStrong,
      volumeOk,
      volatilityOk,
      riskRewardTp1: round(rrTp1, 2),
      riskRewardTp2: round(rrTp2, 2),
      qualified,
      rejectionReasons,
    },
    entryPlan,
    entry,
    stopLoss,
    takeProfit: { tp1, tp2 },
    timestamp: new Date().toISOString(),
  };
}
