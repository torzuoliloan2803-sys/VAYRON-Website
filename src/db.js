// SQLite intégré à Node (aucune compilation native : fonctionne sur tous les hébergeurs, Node >= 22.13)
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const config = require('./config');
const dir = config.dataDir;
fs.mkdirSync(dir, { recursive: true });
const raw = new DatabaseSync(path.join(dir, 'vayron.db'));
raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
const db = {
  prepare: (sql) => raw.prepare(sql),
  exec: (sql) => raw.exec(sql),
  transaction: (fn) => (...args) => {
    raw.exec('BEGIN');
    try { const r = fn(...args); raw.exec('COMMIT'); return r; } catch (e) { raw.exec('ROLLBACK'); throw e; }
  },
};

db.exec(`
CREATE TABLE IF NOT EXISTS sanctions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL,
  moderator_id TEXT NOT NULL,
  type TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  duration_ms INTEGER,
  expires_at INTEGER,
  active INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sanctions_user ON sanctions(user_id);
CREATE INDEX IF NOT EXISTS idx_sanctions_active ON sanctions(active, expires_at);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  closed_by TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT, avatar TEXT, first_login INTEGER, last_login INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT, avatar TEXT, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL,
  category TEXT NOT NULL DEFAULT 'Optimisation',
  available INTEGER NOT NULL DEFAULT 1,
  delivery_type TEXT NOT NULL DEFAULT 'link',
  delivery_content TEXT NOT NULL DEFAULT '',
  license_type TEXT NOT NULL DEFAULT 'none',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  username TEXT,
  email TEXT,
  product_id INTEGER,
  product_name TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'pending',
  delivery_status TEXT NOT NULL DEFAULT 'pending',
  method TEXT NOT NULL DEFAULT 'bank',
  reference TEXT,
  provider_ref TEXT,
  license_type TEXT NOT NULL DEFAULT 'none',
  license_key TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);

CREATE TABLE IF NOT EXISTS giveaways (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL, message_id TEXT, prize TEXT NOT NULL, winners INTEGER NOT NULL DEFAULT 1,
  host_id TEXT NOT NULL, ends_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active', winner_ids TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS giveaway_entries (
  giveaway_id INTEGER NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (giveaway_id, user_id)
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL, actor_id TEXT, action TEXT NOT NULL, details TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_cat ON logs(category, id);
`);

// Migration douce pour les bases créées avant l'ajout des modes de paiement
const cols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
for (const [n, d] of [['method', "TEXT NOT NULL DEFAULT 'bank'"], ['reference', 'TEXT'], ['provider_ref', 'TEXT']])
  if (!cols.includes(n)) db.exec(`ALTER TABLE orders ADD COLUMN ${n} ${d}`);

const pcols = db.prepare('PRAGMA table_info(products)').all().map((c) => c.name);
if (!pcols.includes('license_type')) db.exec("ALTER TABLE products ADD COLUMN license_type TEXT NOT NULL DEFAULT 'none'");
for (const [n, d] of [['license_type', "TEXT NOT NULL DEFAULT 'none'"], ['license_key', 'TEXT']])
  if (!cols.includes(n)) db.exec(`ALTER TABLE orders ADD COLUMN ${n} ${d}`);

// ---- Sanctions : historique complet (jamais de suppression) ----
const scols = db.prepare('PRAGMA table_info(sanctions)').all().map((c) => c.name);
for (const [n, d] of [['username', 'TEXT'], ['moderator_name', 'TEXT'], ['source', "TEXT NOT NULL DEFAULT 'discord'"],
  ['revoked_at', 'INTEGER'], ['revoked_by', 'TEXT'], ['revoke_reason', 'TEXT']])
  if (!scols.includes(n)) db.exec(`ALTER TABLE sanctions ADD COLUMN ${n} ${d}`);

db.exec(`
CREATE TABLE IF NOT EXISTS sanction_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sanction_code TEXT NOT NULL, action TEXT NOT NULL, actor_id TEXT, details TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sevents_code ON sanction_events(sanction_code);
CREATE TABLE IF NOT EXISTS sanction_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, staff_id TEXT NOT NULL, type TEXT NOT NULL, target_id TEXT NOT NULL,
  reason TEXT, duration_ms INTEGER, status TEXT NOT NULL, error TEXT, sanction_code TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sanctions_created ON sanctions(created_at);
CREATE INDEX IF NOT EXISTS idx_sanctions_mod ON sanctions(moderator_id);

CREATE TABLE IF NOT EXISTS staff_perms (user_id TEXT PRIMARY KEY, perms TEXT NOT NULL DEFAULT '', updated_by TEXT, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS absences (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, username TEXT,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL, reason TEXT, comment TEXT,
  created_at INTEGER NOT NULL, ended_at INTEGER, ended_by TEXT, updated_at INTEGER,
  notified_start INTEGER NOT NULL DEFAULT 0, notified_return INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_absences_user ON absences(user_id);
CREATE TABLE IF NOT EXISTS absence_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, absence_id INTEGER NOT NULL, action TEXT NOT NULL, actor_id TEXT, details TEXT, created_at INTEGER NOT NULL
);

-- ---- Rôles du staff configurés depuis le site ----
CREATE TABLE IF NOT EXISTS staff_roles (
  role_id TEXT PRIMARY KEY, title TEXT NOT NULL, level INTEGER NOT NULL DEFAULT 0, perms TEXT NOT NULL DEFAULT '',
  created_by TEXT, created_at INTEGER, updated_by TEXT, updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS role_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL, target_id TEXT NOT NULL, role_id TEXT NOT NULL, role_name TEXT,
  action TEXT NOT NULL, reason TEXT, status TEXT NOT NULL, error TEXT, created_at INTEGER NOT NULL
);

-- ---- API de l'application VAYRON OPTIMIZER ----
CREATE TABLE IF NOT EXISTS app_device_codes (
  device_hash TEXT PRIMARY KEY, user_code TEXT UNIQUE NOT NULL, user_id TEXT, username TEXT, avatar TEXT,
  status TEXT NOT NULL DEFAULT 'pending', hwid TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_tokens (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, username TEXT, avatar TEXT, hwid TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_seen INTEGER
);
CREATE TABLE IF NOT EXISTS app_activations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, license_key TEXT NOT NULL, hwid TEXT NOT NULL, device_name TEXT,
  first_at INTEGER NOT NULL, last_check INTEGER, UNIQUE(user_id, license_key, hwid)
);
CREATE TABLE IF NOT EXISTS app_blacklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT, user_id TEXT, hwid TEXT, reason TEXT NOT NULL,
  actor_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  CHECK(user_id IS NOT NULL OR hwid IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_app_blacklist_user ON app_blacklist(user_id);
CREATE INDEX IF NOT EXISTS idx_app_blacklist_hwid ON app_blacklist(hwid);
CREATE TABLE IF NOT EXISTS app_staff_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, username TEXT, avatar TEXT,
  message TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_staff_messages_created ON app_staff_messages(id);

CREATE TABLE IF NOT EXISTS app_optimizations (
  id TEXT PRIMARY KEY, data TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_games (
  slug TEXT PRIMARY KEY, name TEXT NOT NULL, processes TEXT NOT NULL DEFAULT '', optimization_ids TEXT NOT NULL DEFAULT '',
  notes TEXT, enabled INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_gameconfigs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, game TEXT NOT NULL, version INTEGER NOT NULL, content TEXT NOT NULL, sha256 TEXT NOT NULL,
  notes TEXT, active INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at INTEGER NOT NULL, UNIQUE(game, version)
);
CREATE TABLE IF NOT EXISTS app_releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT, version TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'stable', url TEXT NOT NULL, sha256 TEXT NOT NULL,
  size INTEGER, changelog TEXT, mandatory INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, UNIQUE(version, channel)
);
CREATE TABLE IF NOT EXISTS app_announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'info', active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, level TEXT, module TEXT, message TEXT, app_version TEXT, created_at INTEGER NOT NULL
);
`);

const blacklistCols = db.prepare('PRAGMA table_info(app_blacklist)').all().map(c => c.name);
if (!blacklistCols.includes('batch_id')) db.exec('ALTER TABLE app_blacklist ADD COLUMN batch_id TEXT');
const appDeviceCols = db.prepare('PRAGMA table_info(app_device_codes)').all().map(c => c.name);
if (!appDeviceCols.includes('hwid')) db.exec('ALTER TABLE app_device_codes ADD COLUMN hwid TEXT');
const appTokenCols = db.prepare('PRAGMA table_info(app_tokens)').all().map(c => c.name);
if (!appTokenCols.includes('hwid')) db.exec('ALTER TABLE app_tokens ADD COLUMN hwid TEXT');

module.exports = db;
