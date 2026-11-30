const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const config = require('../../config/config');
const BotRuleModel = require('../db/models/bot-rule.model');
const AccountModel = require('../db/models/account.model');
const waClient = require('../core/whatsapp-client');
const { findMatchingRule } = require('../core/bot-engine');
const { asyncWrap } = require('../middleware/error-handler');

const botUploadDir = path.join(config.uploadPath, 'bot');
if (!fs.existsSync(botUploadDir)) {
  fs.mkdirSync(botUploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: botUploadDir,
  filename: (req, file, cb) => {
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `bot-${Date.now()}-${safeName}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

function safeDeleteFile(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {}
}

router.get('/status', (req, res) => {
  res.json({
    success: true,
    accounts: waClient.listAccounts(),
    stats: BotRuleModel.getStats(),
  });
});

router.put('/accounts/:id/toggle', asyncWrap(async (req, res) => {
  const cur = AccountModel.findById(req.params.id);
  if (!cur) return res.status(404).json({ success: false, error: 'Compte introuvable' });
  const nextVal = req.body && req.body.enabled !== undefined ? Boolean(req.body.enabled) : !cur.bot_enabled;
  const updated = AccountModel.setBotEnabled(req.params.id, nextVal);
  waClient.broadcastAccounts();
  res.json({ success: true, account: updated, botEnabled: !!updated.bot_enabled });
}));

router.get('/rules', (req, res) => {
  const { accountId = '', search = '', status = '' } = req.query;
  const rules = BotRuleModel.findAll({ accountId, search, status });
  const stats = BotRuleModel.getStats();
  res.json({ success: true, rules, stats });
});

router.get('/rules/:id/media', (req, res) => {
  const rule = BotRuleModel.findById(req.params.id);
  if (!rule || !rule.media_path || !fs.existsSync(rule.media_path)) {
    return res.status(404).json({ success: false, error: 'Média introuvable' });
  }
  const disp = req.query.download === '1' ? 'attachment' : 'inline';
  const safeName = String(rule.media_name || path.basename(rule.media_path)).replace(/[\r\n"]/g, '_');
  if (rule.media_mime) res.setHeader('Content-Type', rule.media_mime);
  res.setHeader('Content-Disposition', `${disp}; filename="${safeName}"`);
  res.sendFile(path.resolve(rule.media_path));
});

router.post('/rules', upload.single('media'), asyncWrap(async (req, res) => {
  const mediaPath = req.file ? path.resolve(req.file.path) : null;
  try {
    const {
      account_id = '',
      trigger_text = '',
      match_type = 'contains',
      reply_text = '',
      is_active = '1',
    } = req.body || {};

    const activeFlag = !(is_active === '0' || is_active === 'false' || is_active === false || is_active === 0);
    const rule = BotRuleModel.create({
      account_id: account_id && account_id !== 'global' ? Number(account_id) : null,
      trigger_text,
      match_type,
      reply_text,
      media_path: mediaPath,
      media_name: req.file ? req.file.originalname : null,
      media_mime: req.file ? req.file.mimetype : null,
      is_active: activeFlag ? 1 : 0,
    });
    res.status(201).json({ success: true, rule });
  } catch (err) {
    safeDeleteFile(mediaPath);
    throw err;
  }
}));

router.put('/rules/:id', upload.single('media'), asyncWrap(async (req, res) => {
  const newMediaPath = req.file ? path.resolve(req.file.path) : null;
  try {
    const cur = BotRuleModel.findById(req.params.id);
    if (!cur) {
      safeDeleteFile(newMediaPath);
      return res.status(404).json({ success: false, error: 'Règle introuvable' });
    }

    const body = req.body || {};
    const removeMedia = body.remove_media === '1' || body.remove_media === 'true' || body.remove_media === true;
    const fields = {};

    if (body.account_id !== undefined) {
      fields.account_id = body.account_id && body.account_id !== 'global' ? Number(body.account_id) : null;
    }
    if (body.trigger_text !== undefined) fields.trigger_text = body.trigger_text;
    if (body.match_type !== undefined) fields.match_type = body.match_type;
    if (body.reply_text !== undefined) fields.reply_text = body.reply_text;
    if (body.is_active !== undefined) {
      fields.is_active = !(body.is_active === '0' || body.is_active === 'false' || body.is_active === false || body.is_active === 0);
    }

    if (newMediaPath) {
      fields.media_path = newMediaPath;
      fields.media_name = req.file.originalname;
      fields.media_mime = req.file.mimetype;
    } else if (removeMedia) {
      fields.media_path = null;
      fields.media_name = null;
      fields.media_mime = null;
    }

    const updated = BotRuleModel.update(req.params.id, fields);
    if ((newMediaPath || removeMedia) && cur.media_path && cur.media_path !== updated.media_path) {
      safeDeleteFile(cur.media_path);
    }
    res.json({ success: true, rule: updated });
  } catch (err) {
    safeDeleteFile(newMediaPath);
    throw err;
  }
}));

router.patch('/rules/:id/toggle', asyncWrap(async (req, res) => {
  const cur = BotRuleModel.findById(req.params.id);
  if (!cur) return res.status(404).json({ success: false, error: 'Règle introuvable' });
  const nextVal = req.body && req.body.is_active !== undefined ? Boolean(req.body.is_active) : !cur.is_active;
  const updated = BotRuleModel.setActive(req.params.id, nextVal);
  res.json({ success: true, rule: updated });
}));

router.post('/rules/bulk-toggle', asyncWrap(async (req, res) => {
  const active = Boolean(req.body?.active);
  const accountId = req.body?.account_id ?? null;
  BotRuleModel.setAllActive(active, accountId);
  res.json({ success: true });
}));

router.delete('/rules/:id', asyncWrap(async (req, res) => {
  const cur = BotRuleModel.findById(req.params.id);
  if (!cur) return res.status(404).json({ success: false, error: 'Règle introuvable' });
  BotRuleModel.deleteById(req.params.id);
  safeDeleteFile(cur.media_path);
  res.json({ success: true });
}));

router.post('/test', (req, res) => {
  const { account_id = 1, message = '' } = req.body || {};
  const matched = findMatchingRule(Number(account_id) || 1, message);
  res.json({ success: true, matched: matched || null });
});

module.exports = router;
