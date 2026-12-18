const { EmbedBuilder } = require('discord.js');
const db = require('./db');
const config = require('./config');

let client = null;
const setClient = (c) => { client = c; };
const getClient = () => client;

const COLORS = { moderation: 0xe74c3c, ticket: 0x3498db, order: 0x2ecc71, panel: 0x9b59b6, product: 0xf1c40f, security: 0xe67e22, contact: 0x1abc9c };

/** Journalise en base (toujours) puis dans le salon Discord configuré (si possible). */
async function log(category, action, { actor = null, details = '' } = {}) {
  try {
    db.prepare('INSERT INTO logs(category,actor_id,action,details,created_at) VALUES(?,?,?,?,?)')
      .run(category, actor, action, String(details).slice(0, 4000), Date.now());
  } catch (e) { console.error('[log:db]', e.message); }

  try {
    if (!client || !client.isReady()) return;
    const chId = config.logChannels[category] || config.logChannels.default;
    if (!chId) return;
    const ch = await client.channels.fetch(chId).catch(() => null);
    if (!ch || !ch.isTextBased()) return;
    const embed = new EmbedBuilder()
      .setColor(COLORS[category] || config.messages.color)
      .setTitle(`[${category.toUpperCase()}] ${action}`)
      .setDescription(String(details).slice(0, 3500) || '—')
      .setTimestamp();
    if (actor) embed.addFields({ name: 'Acteur', value: `<@${actor}> (${actor})` });
    await ch.send({ embeds: [embed] });
  } catch (e) { console.error('[log:discord]', e.message); }
}

module.exports = { log, setClient, getClient };
