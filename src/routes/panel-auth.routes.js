const router = require('express').Router();
const SettingModel = require('../db/models/setting.model');
const {
  verifyPassword,
  getPanelUsername,
  setCredentials,
  updateUsernameOnly,
  createSessionToken,
  getSessionFromRequest,
  setSessionCookie,
  clearSessionCookie,
  requirePanelAuthApi,
} = require('../middleware/panel-auth');

const loginAttempts = new Map();
const MAX_ATTEMPTS = 15;
const WINDOW_MS = 5 * 60 * 1000;

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.firstAt > WINDOW_MS) {
    return { blocked: false };
  }
  if (entry.count >= MAX_ATTEMPTS) {
    return { blocked: true };
  }
  return { blocked: false };
}

function recordFailure(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.firstAt > WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, firstAt: now });
  } else {
    entry.count += 1;
  }
}

router.get('/me', (req, res) => {
  const session = getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ success: false, authenticated: false, error: 'Non authentifié' });
  }
  res.json({ success: true, authenticated: true, username: session.u });
});

router.post('/login', (req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (checkRateLimit(ip).blocked) {
    return res.status(429).json({
      success: false,
      error: 'Trop de tentatives échouées. Réessayez dans quelques minutes.',
    });
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const expectedUser = getPanelUsername();
  const storedHash = SettingModel.get('panel_password_hash');

  if (!username || !password || username !== expectedUser || !verifyPassword(password, storedHash)) {
    recordFailure(ip);
    return res.status(401).json({
      success: false,
      error: "Nom d'utilisateur ou mot de passe incorrect",
    });
  }

  loginAttempts.delete(ip);
  const token = createSessionToken(expectedUser);
  setSessionCookie(res, token);
  res.json({ success: true, username: expectedUser });
});

router.post('/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ success: true });
});

router.put('/profile', requirePanelAuthApi, (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || '');
    const newUsername = String(req.body?.newUsername || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    const confirmPassword = req.body?.confirmPassword !== undefined ? String(req.body.confirmPassword) : undefined;

    const storedHash = SettingModel.get('panel_password_hash');
    if (!currentPassword || !verifyPassword(currentPassword, storedHash)) {
      return res.status(400).json({
        success: false,
        error: 'Le mot de passe actuel est incorrect',
      });
    }

    if (!newUsername || newUsername.length < 2 || newUsername.length > 64) {
      return res.status(400).json({
        success: false,
        error: "Le nom d'utilisateur doit contenir entre 2 et 64 caractères",
      });
    }

    if (newPassword) {
      if (newPassword.length < 4) {
        return res.status(400).json({
          success: false,
          error: 'Le nouveau mot de passe doit contenir au moins 4 caractères',
        });
      }
      if (confirmPassword !== undefined && newPassword !== confirmPassword) {
        return res.status(400).json({
          success: false,
          error: 'Les deux nouveaux mots de passe ne correspondent pas',
        });
      }
      setCredentials(newUsername, newPassword);
    } else {
      updateUsernameOnly(newUsername);
    }

    const token = createSessionToken(newUsername);
    setSessionCookie(res, token);
    res.json({
      success: true,
      username: newUsername,
      message: 'Profil mis à jour avec succès',
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
