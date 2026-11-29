const { getDb } = require('../database');

const GroupModel = {
  findAll() {
    return getDb().prepare(`
      SELECT g.*, COUNT(c.id) as contact_count
      FROM contact_groups g
      LEFT JOIN contacts c ON c.group_id = g.id
      GROUP BY g.id
      ORDER BY g.name COLLATE NOCASE ASC
    `).all();
  },

  findById(id) {
    return getDb().prepare('SELECT * FROM contact_groups WHERE id = ?').get(id);
  },

  create(name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Le nom du groupe est obligatoire');
    const db = getDb();
    const existing = db.prepare('SELECT id FROM contact_groups WHERE LOWER(name) = LOWER(?)').get(clean);
    if (existing) throw new Error('Un groupe avec ce nom existe déjà');
    const res = db.prepare('INSERT INTO contact_groups (name) VALUES (?)').run(clean);
    return this.findById(res.lastInsertRowid);
  },

  update(id, name) {
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Le nom du groupe est obligatoire');
    const db = getDb();
    const existing = db.prepare('SELECT id FROM contact_groups WHERE LOWER(name) = LOWER(?) AND id != ?').get(clean, id);
    if (existing) throw new Error('Un groupe avec ce nom existe déjà');
    const res = db.prepare('UPDATE contact_groups SET name = ? WHERE id = ?').run(clean, id);
    if (!res.changes) throw new Error('Groupe introuvable');
    return this.findById(id);
  },

  deleteById(id) {
    return getDb().prepare('DELETE FROM contact_groups WHERE id = ?').run(id);
  },
};

module.exports = GroupModel;
