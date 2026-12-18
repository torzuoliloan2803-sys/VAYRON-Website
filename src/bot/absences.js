const db = require('../db');
const config = require('../config');
const settings = require('../settings');
const { todayParis } = require('../absence-status');

const fr = (d) => d.split('-').reverse().join('/');

/** Envoie une notification dans le salon staff (si configuré). Jamais le motif de l'absence (confidentialité). */
async function notify(client, text) {
  if (!config.staffChannelId || !client?.isReady()) return;
  const ch = await client.channels.fetch(config.staffChannelId).catch(() => null);
  if (ch?.isTextBased()) await ch.send({ content: text, allowedMentions: { parse: [] } }).catch(() => {});
}

/** Notifications de début d'absence et de retour prévu — une seule fois par absence, configurables (pas de spam). */
async function tick(client) {
  const today = todayParis();
  for (const a of db.prepare('SELECT * FROM absences WHERE ended_at IS NULL AND notified_start=0 AND start_date<=? AND end_date>=?').all(today, today)) {
    db.prepare('UPDATE absences SET notified_start=1 WHERE id=?').run(a.id);
    if (settings.bool('absence.notify_start')) await notify(client, `📅 **${a.username}** est absent(e) du ${fr(a.start_date)} au ${fr(a.end_date)}.`);
  }
  for (const a of db.prepare('SELECT * FROM absences WHERE ended_at IS NULL AND notified_return=0 AND end_date<?').all(today)) {
    db.prepare('UPDATE absences SET notified_return=1 WHERE id=?').run(a.id);
    if (settings.bool('absence.notify_return')) await notify(client, `🔔 **${a.username}** devait être de retour (fin d’absence prévue le ${fr(a.end_date)}).`);
  }
}

module.exports = { tick, notify, fr };
