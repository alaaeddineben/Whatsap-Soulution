const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const config = require('../../config/config');
const waClient = require('../core/whatsapp-client');
const { clientGuard } = require('../middleware/client-guard');
const { asyncWrap } = require('../middleware/error-handler');

if (!fs.existsSync(config.uploadPath)) {
  fs.mkdirSync(config.uploadPath, { recursive: true });
}

const storage = multer.diskStorage({
  destination: config.uploadPath,
  filename: (req, file, cb) => cb(null, `chat-${Date.now()}${path.extname(file.originalname)}`),
});
const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

router.get('/', clientGuard, asyncWrap(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 60, 200);
  const accountId = req.query.accountId ? Number(req.query.accountId) : null;
  const chats = await waClient.getChats(limit, accountId);
  res.json({ success: true, chats });
}));

router.get('/:chatId/messages', clientGuard, asyncWrap(async (req, res) => {
  const chatId = decodeURIComponent(req.params.chatId);
  const limit = Math.min(parseInt(req.query.limit) || 50, 150);
  const accountId = req.query.accountId ? Number(req.query.accountId) : null;
  const messages = await waClient.getChatMessages(chatId, limit, accountId);
  res.json({ success: true, messages });
}));

router.get('/:chatId/messages/:messageId/media', clientGuard, asyncWrap(async (req, res) => {
  const chatId = decodeURIComponent(req.params.chatId);
  const messageId = decodeURIComponent(req.params.messageId);
  const accountId = req.query.accountId ? Number(req.query.accountId) : null;
  const item = await waClient.getMessageMedia(chatId, messageId, accountId);

  const disp = req.query.download === '1' ? 'attachment' : 'inline';
  const safeName = String(item.filename || 'fichier').replace(/[\r\n"]/g, '_');
  res.setHeader('Content-Type', item.mimetype);
  res.setHeader('Content-Disposition', `${disp}; filename="${safeName}"`);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=3600');

  const total = item.buffer.length;
  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
    if (!Number.isNaN(start) && start < total) {
      const safeEnd = Math.min(end, total - 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${safeEnd}/${total}`);
      res.setHeader('Content-Length', safeEnd - start + 1);
      return res.end(item.buffer.subarray(start, safeEnd + 1));
    }
  }

  res.setHeader('Content-Length', total);
  res.end(item.buffer);
}));

router.post('/:chatId/messages', upload.single('media'), clientGuard, asyncWrap(async (req, res) => {
  const chatId = decodeURIComponent(req.params.chatId);
  const text = (req.body?.text || '').trim();
  const accountId = req.query.accountId || req.body?.account_id || null;
  const mediaPath = req.file ? path.resolve(req.file.path) : null;
  const originalName = req.file ? req.file.originalname : null;
  if (!text && !mediaPath) {
    return res.status(400).json({ success: false, error: 'Le message ou un fichier est obligatoire' });
  }
  try {
    const message = await waClient.sendChatMessage(chatId, text, mediaPath, originalName, accountId ? Number(accountId) : null);
    res.json({ success: true, message });
  } finally {
    if (mediaPath) {
      try { fs.unlinkSync(mediaPath); } catch (_) {}
    }
  }
}));

module.exports = router;
