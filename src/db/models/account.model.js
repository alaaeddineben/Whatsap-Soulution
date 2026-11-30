const { getDb } = require('../database');

const AccountModel = {
  findAll() {
    return getDb().prepare('SELECT * FROM wa_accounts ORDER BY id ASC').all();
  },

  findById(id) {
    return getDb().prepare('SELECT * FROM wa_accounts WHERE id = ?').get(Number(id));
  },

  create(name, timezone = 'Africa/Casablanca') {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Le nom du compte est obligatoire');
    const tz = String(timezone || 'Africa/Casablanca').trim() || 'Africa/Casablanca';
    const db = getDb();
    const res = db.prepare('INSERT INTO wa_accounts (name, client_id, auto_connect, timezone) VALUES (?, NULL, 1, ?)').run(clean, tz);
    const id = Number(res.lastInsertRowid);
    const clientId = id === 1 ? null : `acc-${id}`;
    if (clientId) {
      db.prepare('UPDATE wa_accounts SET client_id = ? WHERE id = ?').run(clientId, id);
    }
    return this.findById(id);
  },

  update(id, { name, timezone }) {
    const current = this.findById(id);
    if (!current) throw new Error('Compte introuvable');
    const clean = name !== undefined ? String(name).trim() : current.name;
    if (!clean) throw new Error('Le nom du compte est obligatoire');
    const tz = timezone !== undefined ? (String(timezone).trim() || 'Africa/Casablanca') : (current.timezone || 'Africa/Casablanca');
    getDb().prepare('UPDATE wa_accounts SET name = ?, timezone = ? WHERE id = ?').run(clean, tz, Number(id));
    return this.findById(id);
  },

  rename(id, name) {
    return this.update(id, { name });
  },

  updateInfo(id, { phone_number, pushname }) {
    getDb().prepare('UPDATE wa_accounts SET phone_number = ?, pushname = ? WHERE id = ?').run(
      phone_number || null,
      pushname || null,
      Number(id)
    );
  },

  setAutoConnect(id, val) {
    getDb().prepare('UPDATE wa_accounts SET auto_connect = ? WHERE id = ?').run(val ? 1 : 0, Number(id));
  },

  setBotEnabled(id, val) {
    getDb().prepare('UPDATE wa_accounts SET bot_enabled = ? WHERE id = ?').run(val ? 1 : 0, Number(id));
    return this.findById(id);
  },

  deleteById(id) {
    return getDb().prepare('DELETE FROM wa_accounts WHERE id = ?').run(Number(id));
  },
};

module.exports = AccountModel;
