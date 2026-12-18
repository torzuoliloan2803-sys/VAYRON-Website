const db = require('./db');
const DEFAULTS = {
  'absence.notify_declare': '1', 'absence.notify_start': '1', 'absence.notify_return': '1',
  'app.maintenance': '0', 'app.min_version': '0.0.0', 'app.modules': '{}',
};
const get = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? DEFAULTS[k] ?? '';
const set = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
const bool = (k) => get(k) === '1';
module.exports = { get, set, bool, DEFAULTS };
