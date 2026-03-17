import { ADX, ATR, EMA, MACD, RSI, SMA } from "technicalindicators";
import { RECOMMENDATION, MARKET_REGIME } from "../utils/variables.js";

export const round = (value, decimals = 4) => {
  if (typeof value !== "number" || Number.isNaN(value)) return null;
  return Number(value.toFixed(decimals));
};

export const priceSafeDiv = (a, b) => {
  if (
    !Number.isFinite(Number(a)) ||
    !Number.isFinite(Number(b)) ||
    Number(b) === 0
  )
    return 0;
  return Number(a) / Number(b);
};

export const calculateMarkingPoints = (candles) => ({
  close: candles.map((c) => c.close),
  high: candles.map((c) => c.high),
  low: candles.map((c) => c.low),
  volume: candles.map((c) => c.volume),
});

export const calculateIndicators = ({ close, volume, high, low }) => {
  const closedVolumeSeries = volume.slice(0, -1);
  return {
    ema9: EMA.calculate({ period: 9, values: close }).at(-1),
    ema21: EMA.calculate({ period: 21, values: close }).at(-1),
    ema34: EMA.calculate({ period: 34, values: close }).at(-1),
    ema55: EMA.calculate({ period: 55, values: close }).at(-1),
    sma20: SMA.calculate({ period: 20, values: close }).at(-1),
    sma50: SMA.calculate({ period: 50, values: close }).at(-1),
    sma80: SMA.calculate({ period: 80, values: close }).at(-1),
    rsi14: RSI.calculate({ period: 14, values: close }).at(-1),
    macd: MACD.calculate({
      values: close,
      fastPeriod: 12,
      slowPeriod: 26,
      signalPeriod: 9,
      SimpleMAOscillator: false,
      SimpleMASignal: false,
    }).at(-1),
    atr14: ATR.calculate({ high, low, close, period: 14 }).at(-1),
    adx: ADX.calculate({ high, low, close, period: 14 }).at(-1),
    volumeSma20: SMA.calculate({
      period: 20,
      values: closedVolumeSeries.length >= 20 ? closedVolumeSeries : volume,
    }).at(-1),
  };
};

const REQUIRED_DEFINED = [
  "ema9",
  "ema21",
  "ema34",
  "ema55",
  "sma20",
  "sma50",
  "sma80",
  "rsi14",
  "atr14",
  "volumeSma20",
];
const REQUIRED_TRUTHY = ["macd", "adx"];

export const areIndicatorsValid = (indicators) => {
  if (REQUIRED_DEFINED.some((key) => indicators[key] === undefined))
    return false;
  if (REQUIRED_TRUTHY.some((key) => !indicators[key])) return false;
  return true;
};

export const calculateAllIndicators = (candles, indicators, markPoints) => {
  const {
    ema9,
    ema21,
    ema34,
    ema55,
    sma20,
    sma50,
    sma80,
    rsi14,
    macd,
    adx,
    atr14,
    volumeSma20,
  } = indicators;
  const { close, volume, high, low } = markPoints;
  const atrPercent = priceSafeDiv(atr14, close.at(-1)) * 100;
  const latestClosedVolume = volume.at(-2) ?? volume.at(-1);
  const liveVolume = volume.at(-1);
  const closedVolumeRatio = priceSafeDiv(latestClosedVolume, volumeSma20);
  const liveVolumeRatio = priceSafeDiv(liveVolume, volumeSma20);
  const volumeRatio = Math.max(closedVolumeRatio, liveVolumeRatio);

  const recentWindow = 20;
  const recentHigh = high.slice(-recentWindow);
  const recentLow = low.slice(-recentWindow);
  const donchianUpper = recentHigh.length ? Math.max(...recentHigh) : null;
  const donchianLower = recentLow.length ? Math.min(...recentLow) : null;
  const donchianMid =
    Number.isFinite(donchianUpper) && Number.isFinite(donchianLower)
      ? (donchianUpper + donchianLower) / 2
      : null;
  const donchianWidthPct = donchianMid
    ? ((donchianUpper - donchianLower) / donchianMid) * 100
    : null;

  const pv20 = candles
    .slice(-recentWindow)
    .reduce((sum, c) => sum + Number(c.close || 0) * Number(c.volume || 0), 0);
  const vol20 = candles
    .slice(-recentWindow)
    .reduce((sum, c) => sum + Number(c.volume || 0), 0);
  const vwap20 = vol20 > 0 ? pv20 / vol20 : null;
  return {
    ema9: round(ema9),
    ema21: round(ema21),
    ema34: round(ema34),
    ema55: round(ema55),
    sma20: round(sma20),
    sma50: round(sma50),
    sma80: round(sma80),
    rsi14: round(rsi14, 2),
    macd: {
      line: round(macd.MACD),
      signal: round(macd.signal),
      histogram: round(macd.histogram),
    },
    atr14: round(atr14),
    atrPercent: round(atrPercent, 3),
    adx14: {
      adx: round(adx.adx, 2),
      pdi: round(adx.pdi, 2),
      mdi: round(adx.mdi, 2),
    },
    volumeSma20: round(volumeSma20, 2),
    volumeRatio: round(volumeRatio, 3),
    vwap20: round(vwap20),
    donchian20: {
      upper: round(donchianUpper),
      lower: round(donchianLower),
      mid: round(donchianMid),
      widthPct: round(donchianWidthPct, 3),
    },
  };
};

export const calculateBooleans = (indicators, options) => {
  const { price, vwap20, donchMid, donchUpper, donchLower } = options;
  return {
    bullishStack:
      indicators.ema9 > indicators.ema21 &&
      indicators.ema21 > indicators.ema34 &&
      indicators.ema34 > indicators.ema55 &&
      indicators.sma20 > indicators.sma50 &&
      indicators.sma50 > indicators.sma80,
    bearishStack:
      indicators.ema9 < indicators.ema21 &&
      indicators.ema21 < indicators.ema34 &&
      indicators.ema34 < indicators.ema55 &&
      indicators.sma20 < indicators.sma50 &&
      indicators.sma50 < indicators.sma80,
    macdBull:
      indicators.macd.histogram > 0 &&
      indicators.macd.line > indicators.macd.signal,
    macdBear:
      indicators.macd.histogram < 0 &&
      indicators.macd.line < indicators.macd.signal,
    adxStrong: indicators.adx14.adx >= 20,
    volatilityOk: indicators.atrPercent >= 0.22 && indicators.atrPercent <= 4.8,
    volumeOk: (indicators.volumeRatio || 0) >= 0.8,
    volumeWeak: (indicators.volumeRatio || 0) < 0.55,
    priceAboveVwap: price >= vwap20,
    priceBelowVwap: price <= vwap20,
    donchBiasLong: price >= donchMid,
    donchBiasShort: price <= donchMid,
    breakoutLong: price >= donchUpper * 0.997,
    breakdownShort: price <= donchLower * 1.003,
  };
};

export const qualifyRecommendation = (
  recommendation,
  {
    longAligned,
    shortAligned,
    marketRegime,
    volatilityOk,
    volumeWeak,
    indicators,
    price,
    donchUpper,
    donchLower,
    tradeSideMode,
  },
) => {
  const rejectionReasons = [];

  const rules = [
    [
      recommendation === RECOMMENDATION.long && !longAligned,
      "Long not aligned with core trend setup.",
    ],
    [
      recommendation === RECOMMENDATION.short && !shortAligned,
      "Short not aligned with core trend setup.",
    ],
    [
      recommendation !== RECOMMENDATION.neutral &&
        marketRegime !== MARKET_REGIME.trending,
      "Market regime not trending.",
    ],
    [
      recommendation !== RECOMMENDATION.neutral && !volatilityOk,
      "ATR volatility out of range.",
    ],
    [
      recommendation !== RECOMMENDATION.neutral && volumeWeak,
      "Volume ratio too low.",
    ],
    [
      recommendation === RECOMMENDATION.long &&
        (indicators.rsi14 > 72 || price > donchUpper * 1.01),
      "Long too extended.",
    ],
    [
      recommendation === RECOMMENDATION.short &&
        (indicators.rsi14 < 28 || price < donchLower * 0.99),
      "Short too extended.",
    ],
  ];

  let qualified = true;
  for (const [condition, reason] of rules) {
    if (condition) {
      qualified = false;
      rejectionReasons.push(reason);
    }
  }

  if (!qualified) recommendation = RECOMMENDATION.neutral;

  if (
    tradeSideMode === "SHORT_ONLY" &&
    recommendation === RECOMMENDATION.long
  ) {
    recommendation = RECOMMENDATION.neutral;
    qualified = false;
    rejectionReasons.push("LONG disabled by trade side mode.");
  }

  return { recommendation, qualified, rejectionReasons };
};

export const calculateScores = ({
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
}) => {
  let longScore = 0;
  let shortScore = 0;
  const drivers = [];
  if (bullishStack) {
    longScore += 4.2;
    drivers.push("Trend stack bullish");
  }
  if (bearishStack) {
    shortScore += 4.2;
    drivers.push("Trend stack bearish");
  }

  if (price > indicators.ema21) longScore += 1.2;
  else shortScore += 1.2;

  if (macdBull) longScore += 2.6;
  if (macdBear) shortScore += 2.6;

  if (adxStrong) {
    if (indicators.adx14.pdi > indicators.adx14.mdi) longScore += 1.6;
    if (indicators.adx14.mdi > indicators.adx14.pdi) shortScore += 1.6;
  }

  if (indicators.rsi14 >= 52 && indicators.rsi14 <= 67) longScore += 1.8;
  if (indicators.rsi14 >= 33 && indicators.rsi14 <= 48) shortScore += 1.8;

  if (priceAboveVwap) longScore += 1.6;
  if (priceBelowVwap) shortScore += 1.6;

  if (donchBiasLong) longScore += 1.2;
  if (donchBiasShort) shortScore += 1.2;

  if (breakoutLong) longScore += 1.0;
  if (breakdownShort) shortScore += 1.0;

  if (volumeOk && breakoutLong) longScore += 1.3;
  if (volumeOk && breakdownShort) shortScore += 1.3;
  return {
    longScore,
    shortScore,
    drivers,
  };
};

export const findAlignment = ({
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
}) => ({
  longAligned:
    bullishStack &&
    macdBull &&
    price > indicators.ema21 &&
    priceAboveVwap &&
    donchBiasLong &&
    indicators.rsi14 >= 50 &&
    indicators.rsi14 <= 69,
  shortAligned:
    bearishStack &&
    macdBear &&
    price < indicators.ema21 &&
    priceBelowVwap &&
    donchBiasShort &&
    indicators.rsi14 >= 31 &&
    indicators.rsi14 <= 50,
});
