const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const config = require('../../config/config');
const AccountModel = require('../db/models/account.model');
const botEngine = require('./bot-engine');
const { createContextLogger } = require('../utils/logger');

const log = createContextLogger('whatsapp');

const STATE = {
  DISCONNECTED: 'DISCONNECTED',
  INITIALIZING: 'INITIALIZING',
  QR_PENDING: 'QR_PENDING',
  AUTHENTICATED: 'AUTHENTICATED',
  READY: 'READY',
  FAILED: 'FAILED',
};

const sessions = new Map();
const mediaCache = new Map();

function extractThumbDataUrl(m) {
  const b = m?._data?.body;
  if (typeof b === 'string' && b.length > 60 && (b.startsWith('/9j/') || /^[A-Za-z0-9+/=]{80,}$/.test(b))) {
    return `data:image/jpeg;base64,${b}`;
  }
  return null;
}

function serializeChatMessage(m, chatId, accountId = null) {
  const thumb = m.hasMedia ? extractThumbDataUrl(m) : null;
  const isThumbBody = thumb && m.body && m.body === m._data?.body;
  return {
    ...(accountId !== null ? { accountId } : {}),
    id: m.id && m.id._serialized ? m.id._serialized : '',
    chatId,
    fromMe: !!m.fromMe,
    body: isThumbBody ? (m._data?.caption || '') : (m.body || ''),
    type: m.type || 'chat',
    hasMedia: !!m.hasMedia,
    mimetype: m._data?.mimetype || null,
    filename: m._data?.filename || (m.type === 'document' && m.body ? m.body : null),
    thumbDataUrl: thumb,
    timestamp: m.timestamp || 0,
    author: m.author || null,
  };
}
let io = null;
const MAX_RECONNECT = 5;
const RECONNECT_BASE_DELAY = 5000;

function ensureSession(acc) {
  const id = Number(acc.id);
  if (!sessions.has(id)) {
    sessions.set(id, {
      accountId: id,
      name: acc.name,
      clientId: acc.client_id || null,
      client: null,
      state: STATE.DISCONNECTED,
      lastQr: null,
      lastQrDataUrl: null,
      phoneNumber: acc.phone_number || null,
      pushname: acc.pushname || null,
      reconnectAttempts: 0,
      reconnectTimer: null,
    });
  } else {
    const s = sessions.get(id);
    s.name = acc.name;
    s.clientId = acc.client_id || null;
  }
  return sessions.get(id);
}

function syncAccountsFromDb() {
  const rows = AccountModel.findAll();
  rows.forEach(ensureSession);
  return rows;
}

function getDefaultAccountId() {
  syncAccountsFromDb();
  for (const s of sessions.values()) {
    if (s.state === STATE.READY) return s.accountId;
  }
  const first = sessions.keys().next();
  return first.done ? 1 : first.value;
}

function resolveAccountId(accountId) {
  if (accountId !== undefined && accountId !== null && accountId !== '') {
    return Number(accountId);
  }
  return getDefaultAccountId();
}

function getSession(accountId) {
  syncAccountsFromDb();
  const id = resolveAccountId(accountId);
  const s = sessions.get(id);
  if (!s) throw new Error(`Compte WhatsApp #${id} introuvable`);
  return s;
}

function emit(event, data) {
  if (io) io.emit(event, data);
}

function setState(s, newState) {
  s.state = newState;
  log.info(`[#${s.accountId} ${s.name}] State → ${newState}`);
  emit('wa:state', {
    accountId: s.accountId,
    state: newState,
    phoneNumber: s.phoneNumber,
    pushname: s.pushname,
  });
}

function setIo(ioInstance) { io = ioInstance; }

function broadcastAccounts() {
  emit('wa:accounts', { accounts: listAccounts() });
}

function listAccounts() {
  const rows = syncAccountsFromDb();
  return rows.map((acc) => {
    const s = ensureSession(acc);
    return {
      id: s.accountId,
      name: acc.name,
      clientId: acc.client_id || null,
      state: s.state,
      qr: s.lastQr,
      qrDataUrl: s.lastQrDataUrl,
      phoneNumber: s.phoneNumber || acc.phone_number || null,
      pushname: s.pushname || acc.pushname || null,
      autoConnect: !!acc.auto_connect,
      timezone: acc.timezone || 'Africa/Casablanca',
      botEnabled: !!acc.bot_enabled,
    };
  });
}

function getState(accountId = null) {
  syncAccountsFromDb();
  if (accountId !== null && accountId !== undefined && accountId !== '') {
    const s = sessions.get(Number(accountId));
    return s ? s.state : STATE.DISCONNECTED;
  }
  for (const s of sessions.values()) {
    if (s.state === STATE.READY) return STATE.READY;
  }
  const first = sessions.values().next();
  return first.done ? STATE.DISCONNECTED : first.value.state;
}

function getQr(accountId = null) {
  syncAccountsFromDb();
  const id = resolveAccountId(accountId);
  const s = sessions.get(id);
  return s ? { accountId: id, qr: s.lastQr, qrDataUrl: s.lastQrDataUrl } : { qr: null, qrDataUrl: null };
}

function getClient(accountId = null) {
  const s = getSession(accountId);
  if (s.state !== STATE.READY || !s.client) {
    throw new Error(`Le compte WhatsApp « ${s.name} » n'est pas prêt`);
  }
  return s.client;
}

async function initialize(accountId = null) {
  const s = getSession(accountId);
  if ([STATE.INITIALIZING, STATE.QR_PENDING, STATE.AUTHENTICATED, STATE.READY].includes(s.state)) {
    if (s.state === STATE.QR_PENDING && (s.lastQr || s.lastQrDataUrl)) {
      emit('wa:qr', { accountId: s.accountId, qr: s.lastQr, qrDataUrl: s.lastQrDataUrl });
    }
    return;
  }

  if (s.reconnectTimer) {
    clearTimeout(s.reconnectTimer);
    s.reconnectTimer = null;
  }

  s.lastQr = null;
  s.lastQrDataUrl = null;
  setState(s, STATE.INITIALIZING);

  const authOpts = { dataPath: path.resolve(config.waSessionPath) };
  if (s.clientId) authOpts.clientId = s.clientId;

  const client = new Client({
    authStrategy: new LocalAuth(authOpts),
    puppeteer: {
      headless: true,
      executablePath: config.chromePath,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--no-zygote',
        '--disable-gpu',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-sync',
        '--disable-translate',
        '--hide-scrollbars',
        '--metrics-recording-only',
        '--mute-audio',
        '--safebrowsing-disable-auto-update',
        '--ignore-certificate-errors',
        '--ignore-ssl-errors',
      ],
    },
  });

  s.client = client;

  client.on('qr', async (qr) => {
    s.lastQr = qr;
    try {
      s.lastQrDataUrl = await QRCode.toDataURL(qr, { width: 220, margin: 1 });
    } catch (e) {
      log.error('QR DataURL generation failed', { accountId: s.accountId, error: e.message });
      s.lastQrDataUrl = null;
    }
    setState(s, STATE.QR_PENDING);
    emit('wa:qr', { accountId: s.accountId, qr, qrDataUrl: s.lastQrDataUrl });
    log.info(`[#${s.accountId} ${s.name}] QR code generated`);
  });

  client.on('authenticated', () => {
    s.lastQr = null;
    s.lastQrDataUrl = null;
    s.reconnectAttempts = 0;
    setState(s, STATE.AUTHENTICATED);
  });

  client.on('ready', () => {
    s.lastQr = null;
    s.lastQrDataUrl = null;
    s.reconnectAttempts = 0;
    const phone = client.info?.wid?.user || null;
    const pushname = client.info?.pushname || null;
    s.phoneNumber = phone ? `+${phone}` : s.phoneNumber;
    s.pushname = pushname || s.pushname;
    AccountModel.updateInfo(s.accountId, { phone_number: s.phoneNumber, pushname: s.pushname });
    s.readyAtSec = Math.floor(Date.now() / 1000);
    setState(s, STATE.READY);
    log.info(`[#${s.accountId} ${s.name}] WhatsApp client ready (${s.phoneNumber || 'unknown'})`);
    emit('wa:ready', { accountId: s.accountId, phoneNumber: s.phoneNumber, pushname: s.pushname });
  });

  client.on('auth_failure', (msg) => {
    log.error(`[#${s.accountId} ${s.name}] Auth failure`, { msg });
    setState(s, STATE.FAILED);
    emit('wa:auth_failure', { accountId: s.accountId, msg });
  });

  client.on('message', (msg) => {
    botEngine.handleIncomingMessage(s.accountId, msg, client, s.readyAtSec || 0);
  });

  client.on('message_create', (msg) => {
    try {
      const chatId = msg.fromMe ? msg.to : msg.from;
      emit('wa:chat_message', {
        accountId: s.accountId,
        id: msg.id && msg.id._serialized ? msg.id._serialized : '',
        chatId,
        from: msg.from,
        to: msg.to,
        fromMe: !!msg.fromMe,
        body: msg.body || '',
        type: msg.type || 'chat',
        hasMedia: !!msg.hasMedia,
        mimetype: msg._data?.mimetype || null,
        filename: msg._data?.filename || (msg.type === 'document' && msg.body ? msg.body : null),
        timestamp: msg.timestamp || Math.floor(Date.now() / 1000),
        author: msg.author || null,
      });
    } catch (_) {}
  });

  client.on('disconnected', async (reason) => {
    log.warn(`[#${s.accountId} ${s.name}] Disconnected`, { reason });
    setState(s, STATE.DISCONNECTED);
    emit('wa:disconnected', { accountId: s.accountId, reason });
    await scheduleReconnect(s);
  });

  try {
    await client.initialize();
  } catch (err) {
    log.error(`[#${s.accountId} ${s.name}] Initialize threw`, { error: err.message });
    setState(s, STATE.FAILED);
    await scheduleReconnect(s);
  }
}

async function scheduleReconnect(s) {
  if (s.reconnectAttempts >= MAX_RECONNECT) {
    log.error(`[#${s.accountId}] Max reconnect attempts reached`);
    setState(s, STATE.FAILED);
    return;
  }
  s.reconnectAttempts++;
  const delay = RECONNECT_BASE_DELAY * Math.pow(2, s.reconnectAttempts - 1);
  log.info(`[#${s.accountId}] Reconnect attempt ${s.reconnectAttempts} in ${delay}ms`);
  s.reconnectTimer = setTimeout(async () => {
    try {
      await destroy(s.accountId);
      await initialize(s.accountId);
    } catch (err) {
      log.error(`[#${s.accountId}] Reconnect failed`, { error: err.message });
    }
  }, delay);
}

async function destroy(accountId = null) {
  if (accountId === null || accountId === undefined) {
    for (const id of [...sessions.keys()]) {
      await destroy(id);
    }
    return;
  }
  const s = sessions.get(Number(accountId));
  if (!s) return;
  if (s.reconnectTimer) {
    clearTimeout(s.reconnectTimer);
    s.reconnectTimer = null;
  }
  if (s.client) {
    try { await s.client.destroy(); } catch (_) {}
    s.client = null;
  }
  s.lastQr = null;
  s.lastQrDataUrl = null;
  s.state = STATE.DISCONNECTED;
}

async function logout(accountId = null) {
  const s = getSession(accountId);
  if (s.client) {
    try { await s.client.logout(); } catch (_) {}
  }
  await destroy(s.accountId);
  AccountModel.setAutoConnect(s.accountId, false);
  setState(s, STATE.DISCONNECTED);
}

async function forceRestart(accountId = null) {
  const s = getSession(accountId);
  s.reconnectAttempts = 0;
  AccountModel.setAutoConnect(s.accountId, true);
  await destroy(s.accountId);
  initialize(s.accountId).catch((err) => {
    log.error(`[#${s.accountId}] Restart error`, { error: err.message });
  });
}

async function initAll() {
  const rows = syncAccountsFromDb();
  let delay = 0;
  for (const acc of rows) {
    if (!acc.auto_connect) continue;
    setTimeout(() => {
      initialize(acc.id).catch((err) => {
        log.warn(`Initial WA connect failed for #${acc.id}`, { error: err.message });
      });
    }, delay);
    delay += 1500;
  }
}

async function createAccount(name, autoStart = true, timezone = 'Africa/Casablanca') {
  const acc = AccountModel.create(name, timezone);
  const s = ensureSession(acc);
  if (autoStart) {
    initialize(s.accountId).catch((err) => {
      log.error(`New account #${s.accountId} init failed`, { error: err.message });
    });
  }
  return listAccounts().find((a) => a.id === s.accountId);
}

function renameAccount(accountId, name, timezone) {
  const acc = AccountModel.update(accountId, { name, timezone });
  ensureSession(acc);
  return listAccounts().find((a) => a.id === acc.id);
}

async function deleteAccount(accountId) {
  const id = Number(accountId);
  const acc = AccountModel.findById(id);
  if (!acc) throw new Error('Compte introuvable');
  await destroy(id);
  sessions.delete(id);

  const folderName = acc.client_id ? `session-${acc.client_id}` : 'session';
  const sessionDir = path.join(path.resolve(config.waSessionPath), folderName);
  try {
    if (fs.existsSync(sessionDir)) fs.rmSync(sessionDir, { recursive: true, force: true });
  } catch (_) {}

  AccountModel.deleteById(id);
}

async function sendMessage(phone, text, mediaPath = null, accountId = null) {
  const wClient = getClient(accountId);
  const digits = phone.replace(/[^0-9]/g, '');
  const numberId = await wClient.getNumberId(digits);
  if (!numberId) {
    throw new Error(`Numéro non enregistré sur WhatsApp (not registered): ${phone}`);
  }
  const chatId = numberId._serialized;

  try {
    const chat = await wClient.getChatById(chatId);
    await chat.sendSeen();
    await wClient.sendPresenceAvailable();
  } catch (_) {}

  if (text) {
    const { typingDelay } = require('../utils/delay');
    await typingDelay(text);
  }

  if (mediaPath) {
    const media = MessageMedia.fromFilePath(mediaPath);
    const opts = text ? { caption: text } : {};
    await wClient.sendMessage(chatId, media, opts);
  } else {
    await wClient.sendMessage(chatId, text);
  }
}

async function getChats(limit = 60, accountId = null) {
  const wClient = getClient(accountId);
  const chats = await wClient.getChats();
  return chats
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, limit)
    .map((c) => ({
      id: c.id._serialized,
      name: c.name || c.id.user || c.id._serialized,
      isGroup: !!c.isGroup,
      unreadCount: c.unreadCount || 0,
      timestamp: c.timestamp || (c.lastMessage ? c.lastMessage.timestamp : 0),
      lastMessage: c.lastMessage
        ? {
            body: c.lastMessage.body || (c.lastMessage.hasMedia ? '[Média]' : ''),
            fromMe: !!c.lastMessage.fromMe,
            timestamp: c.lastMessage.timestamp || 0,
          }
        : null,
    }));
}

async function getChatMessages(chatId, limit = 50, accountId = null) {
  const wClient = getClient(accountId);
  const chat = await wClient.getChatById(chatId);
  const msgs = await chat.fetchMessages({ limit });
  return msgs.map((m) => serializeChatMessage(m, chatId));
}

async function sendChatMessage(chatId, text, mediaPath = null, originalName = null, accountId = null) {
  const wClient = getClient(accountId);
  let sent;
  if (mediaPath) {
    const media = MessageMedia.fromFilePath(mediaPath);
    if (originalName) media.filename = originalName;
    const opts = text ? { caption: text } : {};
    sent = await wClient.sendMessage(chatId, media, opts);
  } else {
    sent = await wClient.sendMessage(chatId, text);
  }
  return {
    id: sent.id && sent.id._serialized ? sent.id._serialized : '',
    accountId: resolveAccountId(accountId),
    chatId,
    fromMe: true,
    body: sent.body || text || '',
    type: sent.type || (mediaPath ? 'document' : 'chat'),
    hasMedia: !!mediaPath || !!sent.hasMedia,
    mimetype: sent._data?.mimetype || null,
    filename: originalName || sent._data?.filename || null,
    timestamp: sent.timestamp || Math.floor(Date.now() / 1000),
    author: null,
  };
}

async function getMessageMedia(chatId, messageId, accountId = null) {
  const accId = resolveAccountId(accountId);
  const cacheKey = `${accId}:${messageId}`;
  if (mediaCache.has(cacheKey)) {
    return mediaCache.get(cacheKey);
  }

  const wClient = getClient(accId);
  let msg = null;
  try {
    msg = await wClient.getMessageById(messageId);
  } catch (_) {}

  if (!msg && chatId) {
    try {
      const chat = await wClient.getChatById(chatId);
      const msgs = await chat.fetchMessages({ limit: 100 });
      msg = msgs.find((m) => m.id && m.id._serialized === messageId) || null;
    } catch (_) {}
  }

  if (!msg || !msg.hasMedia) {
    throw new Error('Média introuvable');
  }

  let media = null;
  try {
    media = await Promise.race([
      msg.downloadMedia(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Délai dépassé')), 15000)),
    ]);
  } catch (_) {}

  if (!media || !media.data) {
    const thumb = extractThumbDataUrl(msg);
    if (thumb && (msg.type === 'image' || msg.type === 'sticker')) {
      const b64 = thumb.split(',')[1];
      const item = {
        buffer: Buffer.from(b64, 'base64'),
        mimetype: 'image/jpeg',
        filename: 'apercu.jpg',
      };
      return item;
    }
    const err = new Error('Média expiré ou non disponible sur WhatsApp');
    err.status = 404;
    throw err;
  }

  const item = {
    buffer: Buffer.from(media.data, 'base64'),
    mimetype: media.mimetype || msg._data?.mimetype || 'application/octet-stream',
    filename: media.filename || msg._data?.filename || 'fichier',
  };

  if (mediaCache.size >= 25) {
    const oldest = mediaCache.keys().next().value;
    mediaCache.delete(oldest);
  }
  mediaCache.set(cacheKey, item);
  return item;
}

module.exports = {
  initialize,
  initAll,
  destroy,
  logout,
  getClient,
  getState,
  getQr,
  setIo,
  broadcastAccounts,
  STATE,
  listAccounts,
  createAccount,
  renameAccount,
  deleteAccount,
  sendMessage,
  getChats,
  getChatMessages,
  sendChatMessage,
  getMessageMedia,
  forceRestart,
};
