const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const config = require('../../config/config');
const ContactService = require('../services/contact.service');
const { asyncWrap } = require('../middleware/error-handler');
const { createContextLogger } = require('../utils/logger');

const log = createContextLogger('contacts');

if (!fs.existsSync(config.uploadPath)) {
  fs.mkdirSync(config.uploadPath, { recursive: true });
}

const storage = multer.diskStorage({
  destination: config.uploadPath,
  filename: (req, file, cb) => cb(null, `${Date.now()}-${file.originalname}`),
});

const ALLOWED_EXTS = ['.xlsx', '.xls', '.xlsm', '.ods', '.csv', '.tsv', '.pdf', '.docx', '.odt', '.txt', '.vcf', '.rtf', '.html', '.htm', '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'];

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_EXTS.includes(ext)) {
      cb(null, true);
    } else {
      log.warn('Rejected contact import file', { name: file.originalname, mimetype: file.mimetype, ext });
      cb(new Error(`Format non supporté (${ext || 'sans extension'}) : utilisez Excel, CSV, PDF, Word (.docx), TXT ou VCF`));
    }
  },
});

// Groupes
router.get('/groups', asyncWrap(async (req, res) => {
  res.json({ success: true, groups: ContactService.getGroups() });
}));

router.post('/groups', asyncWrap(async (req, res) => {
  const group = ContactService.createGroup(req.body?.name);
  res.status(201).json({ success: true, group });
}));

router.put('/groups/:id', asyncWrap(async (req, res) => {
  const group = ContactService.updateGroup(req.params.id, req.body?.name);
  res.json({ success: true, group });
}));

router.delete('/groups/:id', asyncWrap(async (req, res) => {
  ContactService.deleteGroup(req.params.id);
  res.json({ success: true });
}));

// Contacts
router.get('/', asyncWrap(async (req, res) => {
  const { page = 1, limit = 50, search = '', groupId = '' } = req.query;
  const result = ContactService.getAll({ page: +page, limit: +limit, search, groupId });
  res.json({ success: true, ...result });
}));

router.post('/bulk', asyncWrap(async (req, res) => {
  const { text = '', group_id = null } = req.body || {};
  if (!String(text).trim()) {
    return res.status(400).json({ success: false, error: 'Veuillez saisir au moins un numéro' });
  }
  const result = ContactService.importManualText({ text, group_id });
  res.status(201).json({ success: true, ...result });
}));

router.post('/', asyncWrap(async (req, res) => {
  const contact = ContactService.createContact(req.body || {});
  res.status(201).json({ success: true, contact });
}));

router.put('/:id', asyncWrap(async (req, res) => {
  const contact = ContactService.updateContact(req.params.id, req.body || {});
  res.json({ success: true, contact });
}));

router.post('/import', upload.single('file'), asyncWrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, error: 'Aucun fichier envoyé' });
  const ext = path.extname(req.file.originalname).toLowerCase().replace('.', '');
  const src = ['jpg','jpeg','png','webp','bmp','tif','tiff'].includes(ext) ? 'image' : (['pdf', 'txt', 'csv', 'docx', 'odt', 'vcf'].includes(ext) ? ext : 'excel');
  const groupId = req.body?.group_id ? Number(req.body.group_id) : null;
  const result = await ContactService.importFromExcel(req.file.path, src, groupId);
  log.info('Contacts imported', { file: req.file.originalname, groupId, ...result, invalidList: undefined });
  res.json({ success: true, ...result });
}));

router.delete('/all', asyncWrap(async (req, res) => {
  ContactService.deleteAll(req.query.groupId || '');
  res.json({ success: true, message: 'Contacts supprimés' });
}));

router.delete('/:id', asyncWrap(async (req, res) => {
  ContactService.deleteById(req.params.id);
  res.json({ success: true });
}));

module.exports = router;
