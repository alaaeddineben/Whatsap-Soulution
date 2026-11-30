const { getDb } = require('../database');

const BotRuleModel = {
  findAll({ accountId = null, search = '', status = '' } = {}) {
    const db = getDb();
    let sql = `
      SELECT r.*, a.name AS account_name
      FROM bot_rules r
      LEFT JOIN wa_accounts a ON r.account_id = a.id
      WHERE 1=1
    `;
    const params = [];

    if (accountId === 'global' || accountId === 'null') {
      sql += ' AND r.account_id IS NULL';
    } else if (accountId !== null && accountId !== undefined && accountId !== '' && accountId !== 'all') {
      sql += ' AND r.account_id = ?';
      params.push(Number(accountId));
    }

    if (status === 'active') {
      sql += ' AND r.is_active = 1';
    } else if (status === 'paused') {
      sql += ' AND r.is_active = 0';
    }

    if (search && String(search).trim()) {
      const q = `%${String(search).trim()}%`;
      sql += ' AND (r.trigger_text LIKE ? OR r.reply_text LIKE ? OR r.media_name LIKE ?)';
      params.push(q, q, q);
    }

    sql += ' ORDER BY r.is_active DESC, r.id DESC';
    return db.prepare(sql).all(...params);
  },

  findActiveForAccount(accountId) {
    const db = getDb();
    return db.prepare(`
      SELECT * FROM bot_rules
      WHERE is_active = 1 AND (account_id = ? OR account_id IS NULL)
      ORDER BY
        CASE WHEN account_id IS NOT NULL THEN 0 ELSE 1 END ASC,
        CASE match_type WHEN 'exact' THEN 0 WHEN 'starts_with' THEN 1 ELSE 2 END ASC,
        LENGTH(trigger_text) DESC,
        id DESC
    `).all(Number(accountId));
  },

  findById(id) {
    return getDb().prepare(`
      SELECT r.*, a.name AS account_name
      FROM bot_rules r
      LEFT JOIN wa_accounts a ON r.account_id = a.id
      WHERE r.id = ?
    `).get(Number(id));
  },

  getStats() {
    const row = getDb().prepare(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active,
        COALESCE(SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END), 0) AS paused,
        COALESCE(SUM(hit_count), 0) AS hits
      FROM bot_rules
    `).get();
    return row || { total: 0, active: 0, paused: 0, hits: 0 };
  },

  create({ account_id = null, trigger_text, match_type = 'contains', reply_text = '', media_path = null, media_name = null, media_mime = null, is_active = 1 }) {
    const cleanTrigger = String(trigger_text || '').trim();
    if (!cleanTrigger) throw new Error('Le mot ou la phrase déclencheur est obligatoire');
    const cleanReply = String(reply_text || '').trim();
    if (!cleanReply && !media_path) {
      throw new Error('Une réponse texte ou un fichier média est obligatoire');
    }
    const validType = ['exact', 'contains', 'starts_with'].includes(match_type) ? match_type : 'contains';
    const accId = account_id ? Number(account_id) : null;
    const res = getDb().prepare(`
      INSERT INTO bot_rules (account_id, trigger_text, match_type, reply_text, media_path, media_name, media_mime, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(accId, cleanTrigger, validType, cleanReply, media_path || null, media_name || null, media_mime || null, is_active ? 1 : 0);
    return this.findById(Number(res.lastInsertRowid));
  },

  update(id, { account_id, trigger_text, match_type, reply_text, media_path, media_name, media_mime, is_active }) {
    const cur = this.findById(id);
    if (!cur) throw new Error('Règle introuvable');
    const cleanTrigger = trigger_text !== undefined ? String(trigger_text).trim() : cur.trigger_text;
    if (!cleanTrigger) throw new Error('Le mot ou la phrase déclencheur est obligatoire');

    const cleanReply = reply_text !== undefined ? String(reply_text).trim() : (cur.reply_text || '');
    const nextMediaPath = media_path !== undefined ? media_path : cur.media_path;
    const nextMediaName = media_name !== undefined ? media_name : cur.media_name;
    const nextMediaMime = media_mime !== undefined ? media_mime : cur.media_mime;

    if (!cleanReply && !nextMediaPath) {
      throw new Error('Une réponse texte ou un fichier média est obligatoire');
    }

    const validType = match_type !== undefined
      ? (['exact', 'contains', 'starts_with'].includes(match_type) ? match_type : 'contains')
      : cur.match_type;

    const accId = account_id !== undefined ? (account_id ? Number(account_id) : null) : cur.account_id;
    const activeVal = is_active !== undefined ? (is_active ? 1 : 0) : cur.is_active;

    getDb().prepare(`
      UPDATE bot_rules
      SET account_id = ?, trigger_text = ?, match_type = ?, reply_text = ?,
          media_path = ?, media_name = ?, media_mime = ?, is_active = ?,
          updated_at = datetime('now')
      WHERE id = ?
    `).run(accId, cleanTrigger, validType, cleanReply, nextMediaPath || null, nextMediaName || null, nextMediaMime || null, activeVal, Number(id));

    return this.findById(id);
  },

  setActive(id, active) {
    const cur = this.findById(id);
    if (!cur) throw new Error('Règle introuvable');
    getDb().prepare("UPDATE bot_rules SET is_active = ?, updated_at = datetime('now') WHERE id = ?").run(active ? 1 : 0, Number(id));
    return this.findById(id);
  },

  setAllActive(active, accountId = null) {
    const val = active ? 1 : 0;
    if (accountId === 'global' || accountId === 'null') {
      getDb().prepare("UPDATE bot_rules SET is_active = ?, updated_at = datetime('now') WHERE account_id IS NULL").run(val);
    } else if (accountId !== null && accountId !== undefined && accountId !== '' && accountId !== 'all') {
      getDb().prepare("UPDATE bot_rules SET is_active = ?, updated_at = datetime('now') WHERE account_id = ?").run(val, Number(accountId));
    } else {
      getDb().prepare("UPDATE bot_rules SET is_active = ?, updated_at = datetime('now')").run(val);
    }
  },

  incrementHit(id) {
    getDb().prepare('UPDATE bot_rules SET hit_count = hit_count + 1 WHERE id = ?').run(Number(id));
  },

  deleteById(id) {
    return getDb().prepare('DELETE FROM bot_rules WHERE id = ?').run(Number(id));
  },
};

module.exports = BotRuleModel;
