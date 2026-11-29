const router = require('express').Router();
const waClient = require('../core/whatsapp-client');
const { asyncWrap } = require('../middleware/error-handler');

router.get('/status', (req, res) => {
  const accountId = req.query.accountId || null;
  res.json({
    success: true,
    state: waClient.getState(accountId),
    ...waClient.getQr(accountId),
    accounts: waClient.listAccounts(),
    serverNowMs: Date.now(),
    serverTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  });
});

router.get('/accounts', (req, res) => {
  res.json({ success: true, accounts: waClient.listAccounts() });
});

router.post('/accounts', asyncWrap(async (req, res) => {
  const autoStart = req.body?.autoStart !== false;
  const account = await waClient.createAccount(req.body?.name, autoStart, req.body?.timezone);
  res.status(201).json({ success: true, account });
}));

router.put('/accounts/:id', asyncWrap(async (req, res) => {
  const account = waClient.renameAccount(req.params.id, req.body?.name, req.body?.timezone);
  res.json({ success: true, account });
}));

router.delete('/accounts/:id', asyncWrap(async (req, res) => {
  await waClient.deleteAccount(req.params.id);
  res.json({ success: true });
}));

router.post('/accounts/:id/connect', asyncWrap(async (req, res) => {
  await waClient.forceRestart(req.params.id);
  res.json({ success: true, message: 'Initialisation...', accounts: waClient.listAccounts() });
}));

router.post('/accounts/:id/disconnect', asyncWrap(async (req, res) => {
  await waClient.logout(req.params.id);
  res.json({ success: true, message: 'Déconnecté', accounts: waClient.listAccounts() });
}));

router.post('/accounts/:id/restart', asyncWrap(async (req, res) => {
  await waClient.forceRestart(req.params.id);
  res.json({ success: true, message: 'Redémarrage...', accounts: waClient.listAccounts() });
}));

router.post('/connect', asyncWrap(async (req, res) => {
  const accountId = req.body?.accountId || req.query.accountId || null;
  await waClient.forceRestart(accountId);
  res.json({ success: true, message: 'Initialisation...', state: waClient.getState(accountId), ...waClient.getQr(accountId) });
}));

router.post('/disconnect', asyncWrap(async (req, res) => {
  const accountId = req.body?.accountId || req.query.accountId || null;
  await waClient.logout(accountId);
  res.json({ success: true, message: 'Déconnecté' });
}));

router.post('/restart', asyncWrap(async (req, res) => {
  const accountId = req.body?.accountId || req.query.accountId || null;
  await waClient.forceRestart(accountId);
  res.json({ success: true, message: 'Redémarrage...' });
}));

module.exports = router;
