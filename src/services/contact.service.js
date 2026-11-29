const ContactModel = require('../db/models/contact.model');
const GroupModel = require('../db/models/group.model');
const { parseExcel } = require('../utils/excel-parser');
const { normalize, normalizeList } = require('../utils/phone-normalizer');
const fs = require('fs');

const ContactService = {
  async importFromExcel(filePath, source = 'excel', groupId = null) {
    try {
      const raw = parseExcel(filePath);
      const rawPhones = raw.map((r) => r.phone);
      const nameMap = {};
      raw.forEach((r) => {
        if (r.name) {
          const norm = normalize(r.phone);
          if (norm) nameMap[norm] = r.name;
          nameMap[r.phone] = r.name;
        }
      });

      const { valid, invalid } = normalizeList(rawPhones);
      const gid = groupId ? Number(groupId) : null;

      const contacts = valid.map((phone) => ({
        phone,
        name: nameMap[phone] || null,
        source,
        group_id: gid,
      }));

      const { inserted, updated } = ContactModel.bulkInsert(contacts);
      const duplicates = valid.length - inserted - updated;

      return {
        total: raw.length,
        imported: inserted,
        updated,
        duplicates,
        invalid: invalid.length,
        invalidList: invalid.slice(0, 20),
      };
    } finally {
      try { fs.unlinkSync(filePath); } catch (_) {}
    }
  },

  importManualText({ text = '', group_id = null }) {
    const lines = String(text || '').split(/\r?\n/);
    const rawItems = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t) continue;
      const parts = t.split(/[,;\t]+/).map((s) => s.trim()).filter(Boolean);
      if (parts.length === 2 && /[a-zA-Z\u00C0-\u024F]/.test(parts[1])) {
        rawItems.push({ phone: parts[0], name: parts[1] });
      } else {
        for (const p of parts) rawItems.push({ phone: p, name: null });
      }
    }
    const rawPhones = rawItems.map((r) => r.phone);
    const nameMap = {};
    rawItems.forEach((r) => {
      if (r.name) {
        const norm = normalize(r.phone);
        if (norm) nameMap[norm] = r.name;
      }
    });
    const { valid, invalid } = normalizeList(rawPhones);
    const gid = group_id ? Number(group_id) : null;
    const contacts = valid.map((phone) => ({
      phone,
      name: nameMap[phone] || null,
      source: 'manuel',
      group_id: gid,
    }));
    const { inserted, updated } = ContactModel.bulkInsert(contacts);
    const duplicates = valid.length - inserted - updated;
    return {
      total: rawItems.length,
      imported: inserted,
      updated,
      duplicates,
      invalid: invalid.length,
      invalidList: invalid.slice(0, 20),
    };
  },

  createContact({ phone, name = null, group_id = null }) {
    const e164 = normalize(phone);
    if (!e164) throw new Error(`Numéro de téléphone invalide : ${phone}`);
    return ContactModel.createOne({ phone: e164, name, group_id });
  },

  updateContact(id, { phone, name = null, group_id = null }) {
    const e164 = normalize(phone);
    if (!e164) throw new Error(`Numéro de téléphone invalide : ${phone}`);
    return ContactModel.updateById(id, { phone: e164, name, group_id });
  },

  getAll(opts) { return ContactModel.findAll(opts); },
  deleteById(id) { return ContactModel.deleteById(id); },
  deleteAll(groupId) { return ContactModel.deleteAll(groupId); },
  count() { return ContactModel.count(); },

  getGroups() { return GroupModel.findAll(); },
  createGroup(name) { return GroupModel.create(name); },
  updateGroup(id, name) { return GroupModel.update(id, name); },
  deleteGroup(id) { return GroupModel.deleteById(id); },
};

module.exports = ContactService;
