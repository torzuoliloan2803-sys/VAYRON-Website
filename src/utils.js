const crypto = require('crypto');
const UNITS = { m: 60e3, h: 3600e3, d: 86400e3, w: 604800e3 };

/** "30m", "12h", "7d", "2w" -> millisecondes (ou null) */
function parseDuration(s) {
  const m = /^(\d+)\s*([mhdw])$/i.exec((s || '').trim());
  return m ? parseInt(m[1], 10) * UNITS[m[2].toLowerCase()] : null;
}
function formatDuration(ms) {
  const d = Math.floor(ms / 864e5), h = Math.floor((ms % 864e5) / 36e5), m = Math.floor((ms % 36e5) / 6e4);
  return [d && `${d}j`, h && `${h}h`, m && `${m}min`].filter(Boolean).join(' ') || '< 1min';
}
const code = () => crypto.randomBytes(4).toString('hex').toUpperCase();
module.exports = { parseDuration, formatDuration, code };
