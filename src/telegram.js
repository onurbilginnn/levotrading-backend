import './env.js';
import axios from 'axios';

const TELEGRAM_ENABLED = String(process.env.TELEGRAM_ENABLED || 'false').toLowerCase() === 'true';
const TELEGRAM_BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = String(process.env.TELEGRAM_CHAT_ID || '').trim();
const TELEGRAM_THREAD_ID = String(process.env.TELEGRAM_THREAD_ID || '').trim();
const TELEGRAM_AUTO_DISCOVER_CHAT_ID =
  String(process.env.TELEGRAM_AUTO_DISCOVER_CHAT_ID || 'true').toLowerCase() === 'true';
const TELEGRAM_DISABLE_WEB_PREVIEW =
  String(process.env.TELEGRAM_DISABLE_WEB_PREVIEW || 'true').toLowerCase() === 'true';
const TELEGRAM_NOTIFY_OPEN = String(process.env.TELEGRAM_NOTIFY_OPEN || 'true').toLowerCase() === 'true';
const TELEGRAM_NOTIFY_CLOSED = String(process.env.TELEGRAM_NOTIFY_CLOSED || 'false').toLowerCase() === 'true';
const TELEGRAM_NOTIFY_PENDING = String(process.env.TELEGRAM_NOTIFY_PENDING || 'false').toLowerCase() === 'true';
const TELEGRAM_NOTIFY_PROCESS = String(process.env.TELEGRAM_NOTIFY_PROCESS || 'true').toLowerCase() === 'true';
const TELEGRAM_PROCESS_MIN_INTERVAL_MS = Math.max(5000, Number(process.env.TELEGRAM_PROCESS_MIN_INTERVAL_MS || 3600000));
const API_BASE = TELEGRAM_BOT_TOKEN ? `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}` : '';
let discoveredChatId = '';
let lastProcessSentAt = 0;

const status = {
  enabled: false,
  configIssue: '',
  lastSuccessAt: null,
  lastErrorAt: null,
  lastError: ''
};

function evaluateEnabled() {
  if (!TELEGRAM_ENABLED) {
    status.enabled = false;
    status.configIssue = 'TELEGRAM_ENABLED is false';
    return false;
  }
  if (!TELEGRAM_BOT_TOKEN) {
    status.enabled = false;
    status.configIssue = 'TELEGRAM_BOT_TOKEN is missing';
    return false;
  }
  if (!TELEGRAM_CHAT_ID) {
    if (!TELEGRAM_AUTO_DISCOVER_CHAT_ID) {
      status.enabled = false;
      status.configIssue = 'TELEGRAM_CHAT_ID is missing';
      return false;
    }
    status.enabled = true;
    status.configIssue = 'TELEGRAM_CHAT_ID is missing; auto-discovery will try getUpdates';
    return true;
  }

  status.enabled = true;
  status.configIssue = '';
  return true;
}

async function discoverChatId() {
  if (!TELEGRAM_AUTO_DISCOVER_CHAT_ID || !API_BASE) return '';
  if (discoveredChatId) return discoveredChatId;

  try {
    const response = await axios.get(`${API_BASE}/getUpdates`, { timeout: 8000 });
    const updates = response?.data?.result || [];
    for (let i = updates.length - 1; i >= 0; i -= 1) {
      const update = updates[i] || {};
      const chat =
        update?.message?.chat ||
        update?.edited_message?.chat ||
        update?.channel_post?.chat ||
        update?.edited_channel_post?.chat;
      if (!chat?.id) continue;
      if (['group', 'supergroup', 'channel', 'private'].includes(chat.type)) {
        discoveredChatId = String(chat.id);
        return discoveredChatId;
      }
    }
  } catch (error) {
    const reason = error?.response?.data?.description || error.message;
    status.lastErrorAt = new Date().toISOString();
    status.lastError = reason;
  }

  return '';
}

function num(v, d = 4) {
  if (!Number.isFinite(Number(v))) return '-';
  return Number(v).toFixed(d);
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function sideBadge(side) {
  if (side === 'LONG') return '🟢 <b>LONG</b>';
  if (side === 'SHORT') return '🔴 <b>SHORT</b>';
  return `⚪️ <b>${esc(side || '-')}</b>`;
}

function pnlBadge(pnlUsd) {
  return Number(pnlUsd) >= 0 ? '🟢' : '🔴';
}

function formatOpenPositionMessage(position) {
  const openTime = position?.openedAt ? new Date(position.openedAt).toISOString() : new Date().toISOString();
  return [
    '🚀 <b>NEW POSITION OPENED</b>',
    `🪙 <b>Pair</b>: <code>${esc(position.symbol)}</code>`,
    `🖥️ <b>Platform</b>: <code>${esc(position.provider || 'Binance Futures')}</code>`,
    `📌 <b>Side</b>: ${sideBadge(position.side)}`,
    `⏱️ <b>Timeframe</b>: <code>${esc(position.timeframe)}</code>`,
    `🎯 <b>Entry</b>: <code>${num(position.entry)}</code>`,
    `🛑 <b>Stop Loss</b>: <code>${num(position.stopLoss)}</code>`,
    `🟨 <b>TP1</b>: <code>${num(position.tp1)}</code>`,
    `🟧 <b>TP2</b>: <code>${num(position.tp2)}</code>`,
    `📊 <b>Confidence</b>: <code>${num(position.confidence, 0)}%</code>`,
    `⚡ <b>Leverage</b>: <code>${num(position.leverage, 0)}x</code>`,
    `💵 <b>Margin</b>: <code>$${num(position.margin, 2)}</code>`,
    `🕒 <b>Opened At</b>: <code>${openTime}</code>`
  ].join('\n');
}

function formatClosedPositionMessage(position) {
  const closeTime = position?.closedAt ? new Date(position.closedAt).toISOString() : new Date().toISOString();
  return [
    '📕 <b>POSITION CLOSED</b>',
    `🪙 <b>Pair</b>: <code>${esc(position.symbol)}</code>`,
    `🖥️ <b>Platform</b>: <code>${esc(position.provider || 'Binance Futures')}</code>`,
    `📌 <b>Side</b>: ${sideBadge(position.side)}`,
    `⏱️ <b>Timeframe</b>: <code>${esc(position.timeframe)}</code>`,
    `🎯 <b>Entry</b>: <code>${num(position.entry)}</code>`,
    `🏁 <b>Exit</b>: <code>${num(position.exit)}</code>`,
    `🟨 <b>TP1</b>: <code>${num(position.tp1)}</code>`,
    `🟧 <b>TP2</b>: <code>${num(position.tp2)}</code>`,
    `🧭 <b>Reason</b>: <code>${esc(position.closeReason || '-')}</code>`,
    `${pnlBadge(position.pnlUsd)} <b>PnL</b>: <code>${num(position.pnlPercent, 2)}%</code> | <code>$${num(position.pnlUsd, 2)}</code>`,
    `🕒 <b>Closed At</b>: <code>${closeTime}</code>`
  ].join('\n');
}

function formatPendingPositionMessage(pending) {
  return [
    'Pending entry created',
    `Pair: ${pending.symbol}`,
    `Platform: ${pending.provider || 'Binance Futures'}`,
    `Side: ${pending.side}`,
    `Timeframe: ${pending.timeframe}`,
    `Current: ${num(pending.currentPrice)}`,
    `Preferred Entry: ${num(pending.preferredEntry)}`,
    `Confidence: ${num(pending.confidence, 0)}%`,
    `Reason: ${pending.reason || '-'}`,
    `Created: ${pending.createdAt ? new Date(pending.createdAt).toISOString() : '-'}`,
    `Expires: ${pending.expiresAt ? new Date(pending.expiresAt).toISOString() : '-'}`
  ].join('\n');
}

function formatProcessSummary(summary) {
  return [
    '🧾 <b>HOURLY PROCESS STATUS</b>',
    `🖥️ <b>Platform</b>: <code>${esc(summary.provider || 'Binance Futures')}</code>`,
    `🟦 <b>Open</b>: <code>${summary.openCount}</code>`,
    `🟪 <b>Pending</b>: <code>${summary.pendingCount}</code>`,
    `⬛ <b>Closed</b>: <code>${summary.closedCount}</code>`,
    `🔁 <b>Total Trades</b>: <code>${summary.totalTrades}</code>`,
    `💵 <b>Balance</b>: <code>$${num(summary.balance, 2)}</code>`,
    `💠 <b>Equity</b>: <code>$${num(summary.equity, 2)}</code>`,
    `✅ <b>Realized PnL</b>: <code>$${num(summary.realizedPnl, 2)}</code>`,
    `📈 <b>Unrealized PnL</b>: <code>$${num(summary.unrealizedPnl, 2)}</code>`,
    `🎯 <b>Win Rate</b>: <code>${num(summary.winRate, 2)}%</code>`,
    `🕒 <b>Updated</b>: <code>${new Date().toISOString()}</code>`
  ].join('\n');
}

async function sendMessage(text) {
  if (!evaluateEnabled()) return false;
  const chatId = TELEGRAM_CHAT_ID || discoveredChatId || (await discoverChatId());
  if (!chatId) {
    status.lastErrorAt = new Date().toISOString();
    status.lastError = 'No Telegram chat id resolved. Set TELEGRAM_CHAT_ID or send a message in group for getUpdates.';
    return false;
  }

  const payload = {
    chat_id: chatId,
    text,
    disable_web_page_preview: TELEGRAM_DISABLE_WEB_PREVIEW,
    parse_mode: 'HTML'
  };
  if (TELEGRAM_THREAD_ID) payload.message_thread_id = Number(TELEGRAM_THREAD_ID);

  try {
    await axios.post(`${API_BASE}/sendMessage`, payload, { timeout: 8000 });
    status.lastSuccessAt = new Date().toISOString();
    status.lastError = '';
    return true;
  } catch (error) {
    const reason = error?.response?.data?.description || error.message;
    status.lastErrorAt = new Date().toISOString();
    status.lastError = reason;
    console.warn('[telegram] send failed:', reason);
    return false;
  }
}

export function notifyPositionOpened(position) {
  if (!TELEGRAM_NOTIFY_OPEN) return;
  const message = formatOpenPositionMessage(position);
  void sendMessage(message);
}

export function notifyPositionClosed(position) {
  if (!TELEGRAM_NOTIFY_CLOSED) return;
  const message = formatClosedPositionMessage(position);
  void sendMessage(message);
}

export function notifyPendingCreated(pending) {
  if (!TELEGRAM_NOTIFY_PENDING) return;
  const message = formatPendingPositionMessage(pending);
  void sendMessage(message);
}

export function notifyProcessSummary(summary) {
  if (!TELEGRAM_NOTIFY_PROCESS) return;
  const now = Date.now();
  const due = now - lastProcessSentAt >= TELEGRAM_PROCESS_MIN_INTERVAL_MS;
  if (!due) return;

  lastProcessSentAt = now;
  const message = formatProcessSummary(summary);
  void sendMessage(message);
}

export function getTelegramStatus() {
  evaluateEnabled();
  return {
    ...status,
    hasToken: Boolean(TELEGRAM_BOT_TOKEN),
    chatIdConfigured: Boolean(TELEGRAM_CHAT_ID),
    autoDiscoverChatId: TELEGRAM_AUTO_DISCOVER_CHAT_ID,
    resolvedChatId: TELEGRAM_CHAT_ID || discoveredChatId || '',
    threadIdConfigured: Boolean(TELEGRAM_THREAD_ID),
    notifyOpen: TELEGRAM_NOTIFY_OPEN,
    notifyClosed: TELEGRAM_NOTIFY_CLOSED,
    notifyPending: TELEGRAM_NOTIFY_PENDING,
    notifyProcess: TELEGRAM_NOTIFY_PROCESS,
    processMinIntervalMs: TELEGRAM_PROCESS_MIN_INTERVAL_MS
  };
}

export async function sendTelegramTestMessage(note = 'Telegram test message') {
  return sendMessage(note);
}
