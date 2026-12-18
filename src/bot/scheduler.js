const db = require('../db');
const config = require('../config');
const { log } = require('../logger');
const giveaway = require('./giveaway');
const { addEvent } = require('../moderation-core');
const absences = require('./absences');

/** Lève les tempbans expirés. Basé sur la base de données : survit aux redémarrages. */
async function tick(client) {
  const rows = db.prepare('SELECT * FROM sanctions WHERE active = 1 AND revoked_at IS NULL AND expires_at <= ?').all(Date.now());
  if (!rows.length) return;
  const guild = await client.guilds.fetch(config.discord.guildId).catch(() => null);
  if (!guild) return;
  for (const r of rows) {
    try {
      await guild.members.unban(r.user_id, `Tempban expiré (${r.code})`);
    } catch (e) {
      if (e.code !== 10026) { console.error('[unban]', r.code, e.message); continue; } // 10026 = déjà débanni
    }
    db.prepare('UPDATE sanctions SET active = 0 WHERE id = ?').run(r.id);
    addEvent(r.code, 'expired', null, 'Tempban expiré — membre débanni automatiquement');
    await log('moderation', 'Tempban expiré — membre débanni', { details: `<@${r.user_id}> (${r.user_id}) — sanction \`${r.code}\`` });
  }
}

function startScheduler(client) {
  const run = () => { tick(client).catch((e) => console.error('[scheduler]', e)); giveaway.tick(client).catch((e) => console.error('[giveaway]', e)); absences.tick(client).catch((e) => console.error('[absences]', e)); };
  run();
  setInterval(run, 30_000);
  // Nettoyage des sessions web expirées
  setInterval(() => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()), 3600_000);
}
module.exports = { startScheduler };
