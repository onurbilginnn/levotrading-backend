import './env.js';
import axios from 'axios';

const LLM_ENABLED =
  String(process.env.LLM_ENABLED || (process.env.LLM_TOKEN ? 'true' : 'false')).toLowerCase() === 'true';
const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'openrouter').toLowerCase();
const LLM_TOKEN = process.env.LLM_TOKEN || process.env.OPENAI_API_KEY || '';
const LLM_ENDPOINT = (
  process.env.LLM_ENDPOINT ||
  process.env.OPENAI_BASE_URL ||
  (LLM_PROVIDER === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1')
).replace(/\/$/, '');
const LLM_MODEL = process.env.LLM_MODEL || process.env.OPENAI_MODEL || 'sourceful/riverflow-v2-fast';
const LLM_DECISION_MODEL = process.env.LLM_DECISION_MODEL || process.env.OPENAI_DECISION_MODEL || LLM_MODEL;
const LLM_FALLBACK_MODELS = (process.env.LLM_FALLBACK_MODELS || '')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const LLM_USE_RESPONSE_FORMAT =
  String(process.env.LLM_USE_RESPONSE_FORMAT || (LLM_PROVIDER === 'openai' ? 'true' : 'false')).toLowerCase() ===
  'true';
const OR_APP_URL = process.env.OPENROUTER_APP_URL || 'http://localhost:4000';
const OR_APP_NAME = process.env.OPENROUTER_APP_NAME || 'Neon Trade Desk';
const DEFAULT_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 8000);
const DEFAULT_RETRIES = Number(process.env.LLM_RETRIES || 1);

const state = {
  activeModel: null,
  lastSuccessAt: null,
  lastErrorAt: null,
  lastError: null
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isConfigured() {
  return LLM_ENABLED && ['openai', 'openrouter'].includes(LLM_PROVIDER) && Boolean(LLM_TOKEN) && Boolean(LLM_ENDPOINT) && Boolean(LLM_MODEL);
}

function configIssue() {
  if (!LLM_ENABLED) return 'LLM_ENABLED is false.';
  if (!['openai', 'openrouter'].includes(LLM_PROVIDER)) return `Unsupported LLM_PROVIDER: ${LLM_PROVIDER}`;
  if (!LLM_TOKEN) return 'LLM_TOKEN is empty.';
  if (!LLM_ENDPOINT) return 'LLM_ENDPOINT is empty.';
  if (!LLM_MODEL) return 'LLM_MODEL is empty.';
  return null;
}

function headers() {
  const base = {
    Authorization: `Bearer ${LLM_TOKEN}`,
    'Content-Type': 'application/json'
  };
  if (LLM_PROVIDER === 'openrouter') {
    base['HTTP-Referer'] = OR_APP_URL;
    base['X-Title'] = OR_APP_NAME;
  }
  return base;
}

async function withRetry(fn, retries = DEFAULT_RETRIES) {
  let attempt = 0;
  let lastError = null;

  while (attempt <= retries) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt >= retries) break;
      await sleep(350 * (attempt + 1));
      attempt += 1;
    }
  }

  throw lastError;
}

function markSuccess() {
  state.lastError = null;
  state.lastSuccessAt = new Date().toISOString();
}

function markError(error) {
  state.lastErrorAt = new Date().toISOString();
  state.lastError = error?.response?.data?.error?.message || error?.message || 'Unknown LLM error';
}

function isModelUnavailableError(error) {
  const msg = (error?.response?.data?.error?.message || error?.message || '').toLowerCase();
  return msg.includes('no endpoints found') || msg.includes('model not found') || msg.includes('unknown model');
}

function candidateModels(primaryModel) {
  const first = primaryModel || LLM_MODEL;
  return [...new Set([first, ...LLM_FALLBACK_MODELS])];
}

function extractJsonObject(text) {
  if (typeof text !== 'string') return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  return text.slice(start, end + 1);
}

function slimSignal(signal = {}) {
  return {
    recommendation: signal.recommendation,
    confidence: signal.confidence,
    entry: signal.entry,
    stopLoss: signal.stopLoss,
    tp1: signal?.takeProfit?.tp1,
    tp2: signal?.takeProfit?.tp2,
    scoreDelta: signal?.diagnostics?.scoreDelta,
    trendBias: signal?.diagnostics?.trendBias,
    marketRegime: signal?.diagnostics?.marketRegime,
    rrTp1: signal?.diagnostics?.riskRewardTp1
  };
}

function slimIndicators(indicators = {}) {
  return {
    ema9: indicators.ema9,
    ema21: indicators.ema21,
    rsi14: indicators.rsi14,
    atr14: indicators.atr14,
    macdHist: indicators?.macd?.histogram,
    adx: indicators?.adx14?.adx,
    pdi: indicators?.adx14?.pdi,
    mdi: indicators?.adx14?.mdi
  };
}

async function chat({ model, system, user, maxTokens = 120, temperature = 0.1, responseFormat }) {
  if (!isConfigured()) return null;
  const models = candidateModels(model);
  let lastError = null;

  for (const candidate of models) {
    const body = {
      model: candidate,
      temperature,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    };

    if (responseFormat && LLM_USE_RESPONSE_FORMAT) body.response_format = responseFormat;

    try {
      const response = await withRetry(() =>
        axios.post(`${LLM_ENDPOINT}/chat/completions`, body, {
          headers: headers(),
          timeout: DEFAULT_TIMEOUT_MS
        })
      );
      state.activeModel = candidate;
      markSuccess();
      return response.data?.choices?.[0]?.message?.content || null;
    } catch (error) {
      lastError = error;
      if (!isModelUnavailableError(error)) continue;
    }
  }

  markError(lastError);
  return null;
}

async function chatJson(params) {
  const raw = await chat(params);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    try {
      const extracted = extractJsonObject(raw);
      if (!extracted) return null;
      return JSON.parse(extracted);
    } catch {
      return null;
    }
  }
}

export function isLlmEnabled() {
  return isConfigured();
}

export async function buildLlmExplanation({ symbol, timeframe, price, signal, indicators }) {
  if (!isConfigured()) return null;

  const system =
    'Explain this futures setup in 1-2 short sentences. Be cautious and mention risk.';
  const user = [
    `symbol=${symbol}`,
    `timeframe=${timeframe}`,
    `price=${price}`,
    `signal=${JSON.stringify(slimSignal(signal))}`,
    `indicators=${JSON.stringify(slimIndicators(indicators))}`
  ].join('\n');

  const text = await chat({ model: LLM_MODEL, system, user, maxTokens: 90, temperature: 0.15 });
  return typeof text === 'string' ? text.trim() : null;
}

export async function decideLiveEntry({ symbol, timeframe, signal, indicators }) {
  if (!isConfigured()) {
    return { approve: true, note: 'LLM disabled fallback.' };
  }

  const schema = {
    type: 'json_schema',
    json_schema: {
      name: 'live_entry',
      strict: true,
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          approve: { type: 'boolean' },
          note: { type: 'string' }
        },
        required: ['approve', 'note']
      }
    }
  };

  const system = 'Conservative gate. Return strict JSON only. Reject weak setups.';
  const user = [
    `symbol=${symbol}`,
    `timeframe=${timeframe}`,
    `signal=${JSON.stringify(slimSignal(signal))}`,
    `indicators=${JSON.stringify(slimIndicators(indicators || {}))}`
  ].join('\n');

  const parsed = await chatJson({
    model: LLM_DECISION_MODEL,
    system,
    user,
    maxTokens: 60,
    temperature: 0.1,
    responseFormat: schema
  });

  if (!parsed) return { approve: true, note: 'LLM parse/error fallback.' };
  return {
    approve: Boolean(parsed.approve),
    note: typeof parsed.note === 'string' ? parsed.note.slice(0, 220) : ''
  };
}

export async function decideLiveTimeframe({ symbol, candidates }) {
  const allowed = (candidates || []).map((c) => c.timeframe);
  if (!allowed.length) return { timeframe: 'skip', note: 'No candidates.' };

  if (!isConfigured()) {
    const best = [...candidates].sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0];
    return { timeframe: best?.timeframe || 'skip', note: 'LLM disabled fallback.' };
  }

  const schema = {
    type: 'json_schema',
    json_schema: {
      name: 'timeframe_pick',
      strict: true,
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          timeframe: { type: 'string', enum: [...allowed, 'skip'] },
          note: { type: 'string' }
        },
        required: ['timeframe', 'note']
      }
    }
  };

  const parsed = await chatJson({
    model: LLM_DECISION_MODEL,
    system: 'Pick one timeframe conservatively. Return strict JSON only. Use skip if weak.',
    user: `symbol=${symbol}\ncandidates=${JSON.stringify(candidates)}`,
    maxTokens: 60,
    temperature: 0.1,
    responseFormat: schema
  });

  if (!parsed) {
    const best = [...candidates].sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0];
    return { timeframe: best?.timeframe || 'skip', note: 'LLM parse/error fallback.' };
  }

  return {
    timeframe: allowed.includes(parsed.timeframe) ? parsed.timeframe : 'skip',
    note: typeof parsed.note === 'string' ? parsed.note.slice(0, 220) : ''
  };
}

export async function decideTrialOpenClose({
  symbol,
  timeframe,
  signal,
  indicators,
  lookaheadCandles
}) {
  if (!isConfigured()) {
    return { open: true, closePlan: 'tp1', note: 'LLM disabled fallback.' };
  }

  const schema = {
    type: 'json_schema',
    json_schema: {
      name: 'trial_open_close',
      strict: true,
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          open: { type: 'boolean' },
          closePlan: { type: 'string', enum: ['tp1', 'tp2', 'timeout', 'skip'] },
          note: { type: 'string' }
        },
        required: ['open', 'closePlan', 'note']
      }
    }
  };

  const parsed = await chatJson({
    model: LLM_DECISION_MODEL,
    system: 'Conservative trial engine. Return strict JSON only. Prefer skip when weak.',
    user: [
      `symbol=${symbol}`,
      `timeframe=${timeframe}`,
      `lookahead=${lookaheadCandles}`,
      `signal=${JSON.stringify(slimSignal(signal))}`,
      `indicators=${JSON.stringify(slimIndicators(indicators))}`
    ].join('\n'),
    maxTokens: 70,
    temperature: 0.1,
    responseFormat: schema
  });

  if (!parsed) return { open: true, closePlan: 'tp1', note: 'LLM parse/error fallback.' };
  return {
    open: Boolean(parsed.open),
    closePlan: ['tp1', 'tp2', 'timeout', 'skip'].includes(parsed.closePlan)
      ? parsed.closePlan
      : 'tp1',
    note: typeof parsed.note === 'string' ? parsed.note.slice(0, 240) : ''
  };
}

export function getLlmStatus() {
  const issue = configIssue();
  return {
    enabled: isConfigured(),
    configured: !issue,
    configIssue: issue,
    provider: LLM_PROVIDER,
    model: LLM_MODEL,
    decisionModel: LLM_DECISION_MODEL,
    fallbackModels: LLM_FALLBACK_MODELS,
    activeModel: state.activeModel,
    endpoint: LLM_ENDPOINT,
    usesResponseFormat: LLM_USE_RESPONSE_FORMAT,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    retries: DEFAULT_RETRIES,
    lastSuccessAt: state.lastSuccessAt,
    lastErrorAt: state.lastErrorAt,
    lastError: state.lastError
  };
}
