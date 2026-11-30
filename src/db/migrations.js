const { getDb } = require('./database');

function hasColumn(db, table, col) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  return cols.some((c) => c.name === col);
}

function runMigrations() {
  const db = getDb();
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      client_id TEXT UNIQUE,
      phone_number TEXT,
      pushname TEXT,
      auto_connect INTEGER DEFAULT 1,
      timezone TEXT DEFAULT 'Africa/Casablanca',
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contact_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone TEXT NOT NULL UNIQUE,
      name TEXT,
      source TEXT,
      group_id INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL,
      is_valid INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('single','bulk','scheduled')),
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','running','paused','done','failed')),
      message_text TEXT,
      media_path TEXT,
      scheduled_at TEXT,
      min_delay INTEGER DEFAULT 30000,
      max_delay INTEGER DEFAULT 60000,
      daily_limit INTEGER DEFAULT 50,
      group_id INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL,
      account_id INTEGER REFERENCES wa_accounts(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
      contact_phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','retry')),
      attempt_count INTEGER DEFAULT 0,
      last_error TEXT,
      queued_at TEXT DEFAULT (datetime('now')),
      sent_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status);
    CREATE INDEX IF NOT EXISTS idx_messages_campaign ON messages(campaign_id);

    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL,
      context TEXT,
      message TEXT NOT NULL,
      meta TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_logs_created ON logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    INSERT OR IGNORE INTO settings VALUES ('warmup_day', '1');
    INSERT OR IGNORE INTO settings VALUES ('warmup_enabled', 'true');
    INSERT OR IGNORE INTO settings VALUES ('daily_limit', '50');
    INSERT OR IGNORE INTO settings VALUES ('min_delay', '30000');
    INSERT OR IGNORE INTO settings VALUES ('max_delay', '60000');

    CREATE TABLE IF NOT EXISTS bot_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER REFERENCES wa_accounts(id) ON DELETE CASCADE,
      trigger_text TEXT NOT NULL,
      match_type TEXT NOT NULL DEFAULT 'contains' CHECK(match_type IN ('exact','contains','starts_with')),
      reply_text TEXT,
      media_path TEXT,
      media_name TEXT,
      media_mime TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      hit_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_bot_rules_acc ON bot_rules(account_id, is_active);
  `);

  if (!hasColumn(db, 'contacts', 'group_id')) {
    db.exec('ALTER TABLE contacts ADD COLUMN group_id INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL;');
  }
  if (!hasColumn(db, 'campaigns', 'group_id')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN group_id INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL;');
  }
  if (!hasColumn(db, 'wa_accounts', 'timezone')) {
    db.exec("ALTER TABLE wa_accounts ADD COLUMN timezone TEXT DEFAULT 'Africa/Casablanca';");
  }
  db.exec("UPDATE wa_accounts SET timezone = 'Africa/Casablanca' WHERE timezone IS NULL OR timezone = '';");
  if (!hasColumn(db, 'wa_accounts', 'bot_enabled')) {
    db.exec('ALTER TABLE wa_accounts ADD COLUMN bot_enabled INTEGER NOT NULL DEFAULT 0;');
  }
  if (!hasColumn(db, 'campaigns', 'account_id')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN account_id INTEGER REFERENCES wa_accounts(id) ON DELETE SET NULL;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_contacts_group ON contacts(group_id);');

  const accCount = db.prepare('SELECT COUNT(*) as c FROM wa_accounts').get().c;
  if (accCount === 0) {
    db.prepare("INSERT INTO wa_accounts (id, name, client_id, auto_connect) VALUES (1, 'Compte principal', NULL, 1)").run();
  }
  db.exec('UPDATE campaigns SET account_id = (SELECT id FROM wa_accounts ORDER BY id ASC LIMIT 1) WHERE account_id IS NULL;');
}

module.exports = { runMigrations };
