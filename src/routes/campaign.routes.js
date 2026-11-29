const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const config = require('../../config/config');
const CampaignService = require('../services/campaign.service');
const { asyncWrap } = require('../middleware/error-handler');
const { normalize } = require('../utils/phone-normalizer');

if (!fs.existsSync(config.uploadPath)) {
  fs.mkdirSync(config.uploadPath, { recursive: true });
}

const storage = multer.diskStorage({
  destination: config.uploadPath,
  filename: (req, file, cb) => {
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `camp-${Date.now()}-${safeName}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 25 * 1024 * 1024 } });

router.get('/', asyncWrap(async (req, res) => {
  const { page = 1, limit = 20 } = req.query;
  const result = CampaignService.getAll({ page: +page, limit: +limit });
  res.json({ success: true, ...result });
}));

router.get('/:id', asyncWrap(async (req, res) => {
  const campaign = CampaignService.getById(req.params.id);
  res.json({ success: true, campaign });
}));

router.get('/:id/messages', asyncWrap(async (req, res) => {
  const { page = 1, limit = 50 } = req.query;
  const result = CampaignService.getMessages(req.params.id, { page: +page, limit: +limit });
  res.json({ success: true, ...result });
}));

router.post('/', upload.single('media'), asyncWrap(async (req, res) => {
  const { name, type, message_text = '', scheduled_at, min_delay, max_delay, group_id, account_id } = req.body || {};
  const mediaPath = req.file ? path.resolve(req.file.path) : null;
  if (!name || !type) {
    if (mediaPath) try { fs.unlinkSync(mediaPath); } catch (_) {}
    return res.status(400).json({ success: false, error: 'Le nom et le type sont obligatoires' });
  }
  if (!String(message_text).trim() && !mediaPath) {
    return res.status(400).json({ success: false, error: 'Le message ou un fichier joint est obligatoire' });
  }
  const campaign = CampaignService.create({
    name: String(name).trim(),
    type,
    message_text: String(message_text || '').trim(),
    media_path: mediaPath,
    scheduled_at: scheduled_at || null,
    min_delay: parseInt(min_delay) || undefined,
    max_delay: parseInt(max_delay) || undefined,
    group_id: group_id ? Number(group_id) : null,
    account_id: account_id ? Number(account_id) : 1,
  });
  res.status(201).json({ success: true, campaign });
}));

router.post('/:id/start', asyncWrap(async (req, res) => {
  const { phones, group_id } = req.body || {};
  let campaign;
  if (phones && phones.length) {
    const normalized = phones.map((p) => normalize(p)).filter(Boolean);
    if (!normalized.length) throw new Error('Aucun numéro de téléphone valide');
    campaign = CampaignService.startBulk(req.params.id, normalized);
  } else {
    campaign = CampaignService.startBulkAllContacts(req.params.id, group_id);
  }
  res.json({ success: true, campaign });
}));

router.post('/:id/pause', asyncWrap(async (req, res) => {
  const campaign = CampaignService.pause(req.params.id);
  res.json({ success: true, campaign });
}));

router.post('/:id/resume', asyncWrap(async (req, res) => {
  const campaign = CampaignService.resume(req.params.id);
  res.json({ success: true, campaign });
}));

router.delete('/:id', asyncWrap(async (req, res) => {
  try {
    const camp = CampaignService.getById(req.params.id);
    if (camp?.media_path) {
      try { fs.unlinkSync(camp.media_path); } catch (_) {}
    }
  } catch (_) {}
  CampaignService.delete(req.params.id);
  res.json({ success: true });
}));

module.exports = router;
