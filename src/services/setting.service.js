const SettingModel = require('../db/models/setting.model');

const ALLOWED_KEYS = ['warmup_enabled', 'warmup_day', 'daily_limit', 'min_delay', 'max_delay'];

const SettingService = {
  getAll() {
    const all = SettingModel.getAll();
    const out = {};
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith('panel_')) out[k] = v;
    }
    return out;
  },

  update(key, value) {
    if (!ALLOWED_KEYS.includes(key)) throw new Error(`Paramètre inconnu : ${key}`);
    SettingModel.set(key, value);
    return { key, value };
  },

  updateMany(obj) {
    const results = [];
    for (const [key, value] of Object.entries(obj)) {
      if (ALLOWED_KEYS.includes(key)) {
        SettingModel.set(key, value);
        results.push({ key, value });
      }
    }
    return results;
  },
};

module.exports = SettingService;
