const { getDb } = require('../database');

const ContactModel = {
  bulkInsert(contacts) {
    const db = getDb();
    const findByPhone = db.prepare('SELECT id, group_id, name FROM contacts WHERE phone = ?');
    const insertStmt = db.prepare('INSERT INTO contacts (phone, name, source, group_id) VALUES (?, ?, ?, ?)');
    const updateStmt = db.prepare('UPDATE contacts SET group_id = ?, name = COALESCE(?, name) WHERE id = ?');
    let inserted = 0;
    let updated = 0;
    db.exec('BEGIN');
    try {
      for (const row of contacts) {
        const gid = row.group_id ? Number(row.group_id) : null;
        const existing = findByPhone.get(row.phone);
        if (!existing) {
          insertStmt.run(row.phone, row.name || null, row.source || 'excel', gid);
          inserted++;
        } else if (gid && existing.group_id !== gid) {
          updateStmt.run(gid, row.name || null, existing.id);
          updated++;
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { inserted, updated };
  },

  createOne({ phone, name = null, source = 'manuel', group_id = null }) {
    const db = getDb();
    const gid = group_id ? Number(group_id) : null;
    const existing = db.prepare('SELECT id FROM contacts WHERE phone = ?').get(phone);
    if (existing) throw new Error('Ce numéro existe déjà dans les contacts');
    const res = db.prepare('INSERT INTO contacts (phone, name, source, group_id) VALUES (?, ?, ?, ?)').run(phone, name || null, source, gid);
    return this.findById(res.lastInsertRowid);
  },

  updateById(id, { phone, name, group_id }) {
    const db = getDb();
    const current = this.findById(id);
    if (!current) throw new Error('Contact introuvable');
    const dup = db.prepare('SELECT id FROM contacts WHERE phone = ? AND id != ?').get(phone, id);
    if (dup) throw new Error('Un autre contact utilise déjà ce numéro');
    const gid = group_id ? Number(group_id) : null;
    db.prepare('UPDATE contacts SET phone = ?, name = ?, group_id = ? WHERE id = ?').run(phone, name || null, gid, id);
    return this.findById(id);
  },

  findAll({ page = 1, limit = 50, search = '', groupId = '' } = {}) {
    const db = getDb();
    const offset = (page - 1) * limit;
    const pattern = `%${search}%`;
    const whereParts = ["(c.phone LIKE ? OR COALESCE(c.name, '') LIKE ?)"];
    const params = [pattern, pattern];

    if (groupId === 'none') {
      whereParts.push('c.group_id IS NULL');
    } else if (groupId && !Number.isNaN(Number(groupId))) {
      whereParts.push('c.group_id = ?');
      params.push(Number(groupId));
    }

    const whereSql = whereParts.join(' AND ');
    const rows = db.prepare(`
      SELECT c.*, g.name as group_name
      FROM contacts c
      LEFT JOIN contact_groups g ON c.group_id = g.id
      WHERE ${whereSql}
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    const total = db.prepare(`
      SELECT COUNT(*) as total
      FROM contacts c
      WHERE ${whereSql}
    `).get(...params).total;

    return { rows, total, page, limit };
  },

  findById(id) {
    return getDb().prepare(`
      SELECT c.*, g.name as group_name
      FROM contacts c
      LEFT JOIN contact_groups g ON c.group_id = g.id
      WHERE c.id = ?
    `).get(id);
  },

  deleteById(id) {
    return getDb().prepare('DELETE FROM contacts WHERE id = ?').run(id);
  },

  deleteAll(groupId = '') {
    const db = getDb();
    if (groupId === 'none') {
      return db.prepare('DELETE FROM contacts WHERE group_id IS NULL').run();
    }
    if (groupId && !Number.isNaN(Number(groupId))) {
      return db.prepare('DELETE FROM contacts WHERE group_id = ?').run(Number(groupId));
    }
    return db.prepare('DELETE FROM contacts').run();
  },

  count() {
    return getDb().prepare('SELECT COUNT(*) as count FROM contacts').get().count;
  },
};

module.exports = ContactModel;
