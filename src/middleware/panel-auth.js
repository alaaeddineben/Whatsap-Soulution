const crypto = require('crypto');
const SettingModel = require('../db/models/setting.model');

const COOKIE_NAME = 'ws_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 jours

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  const expectedBuf = Buffer.from(hashHex, 'hex');
  const actualBuf = crypto.scryptSync(String(password), salt, 64);
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function getSessionSecret() {
  let secret = SettingModel.get('panel_session_secret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    SettingModel.set('panel_session_secret', secret);
  }
  return secret;
}

function getTokenVersion() {
  let ver = SettingModel.get('panel_token_version');
  if (!ver) {
    ver = '1';
    SettingModel.set('panel_token_version', ver);
  }
  return ver;
}

function getPanelUsername() {
  return SettingModel.get('panel_username') || 'admin';
}

function setCredentials(username, password) {
  const cleanUser = String(username || '').trim();
  if (cleanUser.length < 2 || cleanUser.length > 64) {
    throw new Error("Le nom d'utilisateur doit contenir entre 2 et 64 caractères");
  }
  if (!password || String(password).length < 4) {
    throw new Error('Le mot de passe doit contenir au moins 4 caractères');
  }
  SettingModel.set('panel_username', cleanUser);
  SettingModel.set('panel_password_hash', hashPassword(String(password)));
  SettingModel.set('panel_token_version', String(Date.now()));
  getSessionSecret();
  return cleanUser;
}

function updateUsernameOnly(username) {
  const cleanUser = String(username || '').trim();
  if (cleanUser.length < 2 || cleanUser.length > 64) {
    throw new Error("Le nom d'utilisateur doit contenir entre 2 et 64 caractères");
  }
  SettingModel.set('panel_username', cleanUser);
  SettingModel.set('panel_token_version', String(Date.now()));
  return cleanUser;
}

function ensureDefaultAdmin() {
  getSessionSecret();
  getTokenVersion();
  const existingUser = SettingModel.get('panel_username');
  const existingHash = SettingModel.get('panel_password_hash');
  if (!existingUser || !existingHash) {
    const defUser = (process.env.PANEL_USER || 'admin').trim();
    const defPass = process.env.PANEL_PASS || 'admin123';
    SettingModel.set('panel_username', defUser);
    SettingModel.set('panel_password_hash', hashPassword(defPass));
  }
}

function signPayload(payloadB64) {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
}

function createSessionToken(username) {
  const payload = {
    u: username,
    v: getTokenVersion(),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const idx = token.indexOf('.');
  if (idx <= 0) return null;
  const payloadB64 = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!payloadB64 || !sig) return null;

  const expectedSig = signPayload(payloadB64);
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || !payload.exp || payload.exp <= Date.now()) return null;
    if (payload.u !== getPanelUsername()) return null;
    if (payload.v !== getTokenVersion()) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function getSessionFromCookieHeader(cookieHeader) {
  const cookies = parseCookies(cookieHeader);
  return verifySessionToken(cookies[COOKIE_NAME]);
}

function getSessionFromRequest(req) {
  return getSessionFromCookieHeader(req.headers?.cookie);
}

function setSessionCookie(res, token) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}

function requirePanelAuthApi(req, res, next) {
  const session = getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({
      success: false,
      error: 'Authentification requise',
      code: 'AUTH_REQUIRED',
    });
  }
  req.panelUser = session.u;
  next();
}

function requirePanelAuthSocket(socket, next) {
  const session = getSessionFromCookieHeader(socket.handshake?.headers?.cookie);
  if (!session) {
    return next(new Error('Authentification requise'));
  }
  socket.panelUser = session.u;
  next();
}

module.exports = {
  hashPassword,
  verifyPassword,
  ensureDefaultAdmin,
  getPanelUsername,
  setCredentials,
  updateUsernameOnly,
  createSessionToken,
  verifySessionToken,
  getSessionFromRequest,
  setSessionCookie,
  clearSessionCookie,
  requirePanelAuthApi,
  requirePanelAuthSocket,
};
