const crypto = require('crypto');
const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, MessageFlags } = require('discord.js');
const db = require('../db');
const config = require('../config');
const { log } = require('../logger');
const { isStaff } = require('../permissions');
const { parseDuration, formatDuration } = require('../utils');
const { guard, deny } = require('./commands/moderation');

const EPH = MessageFlags.Ephemeral;
const entries = (id) => db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id=?').all(id).map((r) => r.user_id);
const get = (id) => db.prepare('SELECT * FROM giveaways WHERE id=?').get(id);

function pick(pool, n) { // tirage équitable (crypto), sans doublon
  const a = [...pool];
  for (let k = a.length - 1; k > 0; k--) { const j = crypto.randomInt(k + 1); [a[k], a[j]] = [a[j], a[k]]; }
  return a.slice(0, n);
}

function embed(g, ended = false, winners = []) {
  const e = new EmbedBuilder().setColor(ended ? 0x6b7280 : config.messages.color).setTitle(`🎉 ${g.prize}`).setTimestamp(g.ends_at);
  if (!ended) e.setDescription(`Cliquez sur le bouton pour participer !\n\n⏰ Fin : <t:${Math.floor(g.ends_at / 1000)}:R> (<t:${Math.floor(g.ends_at / 1000)}:f>)\n🏆 Gagnant(s) : **${g.winners}**\n👤 Organisé par <@${g.host_id}>`);
  else e.setDescription(winners.length ? `🏆 Gagnant(s) : ${winners.map((w) => `<@${w}>`).join(', ')}\n👤 Organisé par <@${g.host_id}>` : `Aucun participant.\n👤 Organisé par <@${g.host_id}>`).setFooter({ text: 'Giveaway terminé' });
  return e;
}

/** Termine un giveaway (ou relance un tirage). */
async function finish(client, g, { reroll = false } = {}) {
  const all = entries(g.id);
  const prev = g.winner_ids ? JSON.parse(g.winner_ids) : [];
  let pool = reroll ? all.filter((u) => !prev.includes(u)) : all;
  if (reroll && !pool.length) pool = all;
  const winners = pick(pool, g.winners);
  db.prepare("UPDATE giveaways SET status='ended', winner_ids=? WHERE id=?").run(JSON.stringify(winners), g.id);
  const ch = await client.channels.fetch(g.channel_id).catch(() => null);
  if (ch) {
    const msg = g.message_id ? await ch.messages.fetch(g.message_id).catch(() => null) : null;
    if (msg) await msg.edit({ embeds: [embed(g, true, winners)], components: [] }).catch(() => {});
    await ch.send({
      content: winners.length ? `🎉 ${reroll ? 'Nouveau tirage' : 'Félicitations'} ${winners.map((w) => `<@${w}>`).join(' ')} ! Vous gagnez **${g.prize}**.` : `😕 Giveaway **${g.prize}** terminé : aucun participant.`,
      allowedMentions: { users: winners }, ...(msg ? { reply: { messageReference: msg.id, failIfNotExists: false } } : {}),
    }).catch(() => {});
  }
  await log('moderation', reroll ? 'Giveaway : reroll' : 'Giveaway terminé', { details: `#${g.id} ${g.prize}\nParticipants : ${all.length}\nGagnants : ${winners.map((w) => `<@${w}>`).join(', ') || '—'}` });
}

async function tick(client) {
  for (const g of db.prepare("SELECT * FROM giveaways WHERE status='active' AND ends_at<=?").all(Date.now())) await finish(client, g).catch((e) => console.error('[giveaway]', e.message));
}

const idOpt = (o) => o.setName('id').setDescription('ID du giveaway').setRequired(true).setMinValue(1);

const commands = [{
  data: new SlashCommandBuilder().setName('giveaway').setDescription('Gérer les giveaways (staff)').setDMPermission(false)
    .addSubcommand((s) => s.setName('start').setDescription('Lancer un giveaway')
      .addStringOption((o) => o.setName('prix').setDescription('Lot à gagner').setRequired(true).setMaxLength(200))
      .addStringOption((o) => o.setName('duree').setDescription('Durée : 30m, 2h, 1d, 1w').setRequired(true))
      .addIntegerOption((o) => o.setName('gagnants').setDescription('Nombre de gagnants (défaut 1)').setMinValue(1).setMaxValue(20))
      .addChannelOption((o) => o.setName('salon').setDescription('Salon (défaut : actuel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((s) => s.setName('end').setDescription('Terminer un giveaway maintenant').addIntegerOption(idOpt))
    .addSubcommand((s) => s.setName('reroll').setDescription('Retirer au sort de nouveaux gagnants').addIntegerOption(idOpt))
    .addSubcommand((s) => s.setName('list').setDescription('Giveaways en cours')),
  async execute(i) {
    if (!(await guard(i, 'giveaways.manage'))) return;
    const sub = i.options.getSubcommand();
    if (sub === 'list') {
      const rows = db.prepare("SELECT * FROM giveaways WHERE status='active' ORDER BY ends_at").all();
      return i.reply({ content: rows.length ? rows.map((g) => `**#${g.id}** ${g.prize} — <#${g.channel_id}> — fin <t:${Math.floor(g.ends_at / 1000)}:R> — ${entries(g.id).length} participant(s)`).join('\n') : 'Aucun giveaway en cours.', flags: EPH });
    }
    if (sub === 'start') {
      const ms = parseDuration(i.options.getString('duree'));
      if (!ms || ms < 60_000 || ms > 60 * 864e5) return deny(i, 'Durée invalide. Exemples : `30m`, `2h`, `1d`, `1w` (1 min à 60 j).');
      const ch = i.options.getChannel('salon') || i.channel;
      const perms = ch.permissionsFor(i.guild.members.me);
      if (!perms?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) return deny(i, `Je ne peux pas écrire dans <#${ch.id}>.`);
      const info = db.prepare('INSERT INTO giveaways(channel_id,prize,winners,host_id,ends_at,created_at) VALUES(?,?,?,?,?,?)')
        .run(ch.id, i.options.getString('prix'), i.options.getInteger('gagnants') || 1, i.user.id, Date.now() + ms, Date.now());
      const g = get(info.lastInsertRowid);
      const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`giveaway:join:${g.id}`).setLabel('Participer').setEmoji('🎉').setStyle(ButtonStyle.Primary));
      const msg = await ch.send({ embeds: [embed(g)], components: [row] });
      db.prepare('UPDATE giveaways SET message_id=? WHERE id=?').run(msg.id, g.id);
      await log('moderation', 'Giveaway lancé', { actor: i.user.id, details: `#${g.id} ${g.prize}\nDurée : ${formatDuration(ms)}\n${msg.url}` });
      return i.reply({ content: `✅ Giveaway **#${g.id}** lancé : ${msg.url}`, flags: EPH });
    }
    const g = get(i.options.getInteger('id'));
    if (!g) return deny(i, 'Giveaway introuvable.');
    await i.deferReply({ flags: EPH });
    if (sub === 'end') {
      if (g.status !== 'active') return i.editReply('❌ Ce giveaway est déjà terminé (utilisez `/giveaway reroll`).');
      await finish(i.client, g); return i.editReply('✅ Giveaway terminé.');
    }
    if (g.status === 'active') return i.editReply('❌ Ce giveaway est encore en cours.');
    await finish(i.client, g, { reroll: true }); return i.editReply('✅ Nouveau tirage effectué.');
  },
}];

async function handleButton(i) {
  const g = get(Number(i.customId.split(':')[2]));
  if (!g || g.status !== 'active' || g.ends_at <= Date.now()) return i.reply({ content: '⌛ Ce giveaway est terminé.', flags: EPH });
  if (i.user.bot) return;
  const has = db.prepare('SELECT 1 FROM giveaway_entries WHERE giveaway_id=? AND user_id=?').get(g.id, i.user.id);
  if (has) db.prepare('DELETE FROM giveaway_entries WHERE giveaway_id=? AND user_id=?').run(g.id, i.user.id);
  else db.prepare('INSERT INTO giveaway_entries(giveaway_id,user_id) VALUES(?,?)').run(g.id, i.user.id);
  const n = entries(g.id).length;
  await i.reply({ content: has ? `❎ Participation retirée (${n} participant(s)).` : `🎉 Participation enregistrée ! (${n} participant(s)). Recliquez pour vous retirer.`, flags: EPH });
}

module.exports = { commands, handleButton, tick };
