const waClient = require('../core/whatsapp-client');

function clientGuard(req, res, next) {
  const accountId = req.query.accountId || req.body?.account_id || null;
  const st = waClient.getState(accountId);
  if (st !== waClient.STATE.READY) {
    return res.status(503).json({
      success: false,
      error: accountId ? 'Ce compte WhatsApp n\'est pas prêt' : 'Aucun compte WhatsApp n\'est prêt',
      state: st,
    });
  }
  next();
}

module.exports = { clientGuard };
