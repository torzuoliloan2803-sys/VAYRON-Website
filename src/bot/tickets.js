const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType,
  PermissionFlagsBits: P, AttachmentBuilder, MessageFlags, PermissionFlagsBits,
} = require('discord.js');
const db = require('../db');
const config = require('../config');
const { log } = require('../logger');
const { hasOwnerRole, ticketRoleIds, hasPerm } = require('../permissions');
const { guard, deny } = require('./commands/moderation');

const EPH = MessageFlags.Ephemeral;
const M = config.messages;
const CATS = {
  support: { label: 'Support', emoji: '🛠️', style: ButtonStyle.Primary },
  achat: { label: 'Achat', emoji: '🛒', style: ButtonStyle.Success },
  autre: { label: 'Autre', emoji: '💬', style: ButtonStyle.Secondary },
  convocation: { label: 'Convocation', emoji: '⚖️', style: ButtonStyle.Danger, panel: false }, // créé uniquement par /convocation
};
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const getTicket = (channelId) => db.prepare('SELECT * FROM tickets WHERE channel_id=?').get(channelId);

/* ---------- Panneau ---------- */
async function sendPanel(client) {
  const ch = await client.channels.fetch(config.ticket.channelId);
  const old = await ch.messages.fetch({ limit: 50 }).catch(() => null);
  if (old) for (const m of old.values()) if (m.author.id === client.user.id && m.embeds[0]?.title === M.panelTitle) await m.delete().catch(() => {});
  const embed = new EmbedBuilder().setColor(M.color).setTitle(M.panelTitle).setDescription(M.panelDescription).setFooter({ text: M.panelFooter });
  const row = new ActionRowBuilder().addComponents(
    ...Object.entries(CATS).filter(([, c]) => c.panel !== false).map(([k, c]) => new ButtonBuilder().setCustomId(`ticket:open:${k}`).setLabel(c.label).setEmoji(c.emoji).setStyle(c.style)));
  return ch.send({ embeds: [embed], components: [row] });
}

const MEMBER_PERMS = { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true };
const catChoices = ['support', 'achat', 'autre'].map((k) => ({ name: CATS[k].label, value: k }));

const commands = [{
  data: new SlashCommandBuilder().setName('ticket').setDescription('Gérer les tickets depuis Discord (staff)').setDMPermission(false)
    .addSubcommand((s) => s.setName('creer').setDescription('Ouvrir un ticket pour un membre')
      .addUserOption((o) => o.setName('membre').setDescription('Membre').setRequired(true))
      .addStringOption((o) => o.setName('categorie').setDescription('Catégorie').addChoices(...catChoices)))
    .addSubcommand((s) => s.setName('ajouter').setDescription('Ajouter un membre au ticket actuel')
      .addUserOption((o) => o.setName('membre').setDescription('Membre').setRequired(true)))
    .addSubcommand((s) => s.setName('retirer').setDescription('Retirer un membre du ticket actuel')
      .addUserOption((o) => o.setName('membre').setDescription('Membre').setRequired(true)))
    .addSubcommand((s) => s.setName('renommer').setDescription('Renommer le ticket actuel')
      .addStringOption((o) => o.setName('nom').setDescription('Nouveau nom').setRequired(true).setMaxLength(60))),
  async execute(i) {
    if (!(await guard(i, 'tickets.manage'))) return;
    const sub = i.options.getSubcommand();
    if (sub === 'creer') {
      const user = i.options.getUser('membre');
      if (user.bot) return deny(i, 'Impossible pour un bot.');
      await i.deferReply({ flags: EPH });
      try {
        const ch = await createTicket({ guild: i.guild, client: i.client, user, key: i.options.getString('categorie') || 'support', openedBy: i.user.id });
        return i.editReply(`✅ Ticket créé pour <@${user.id}> : <#${ch.id}>`);
      } catch (e) { return i.editReply(`❌ ${e.message}`); }
    }
    const t = getTicket(i.channelId);
    if (!t || t.status === 'deleted') return deny(i, 'Cette commande doit être utilisée dans un salon de ticket.');
    if (sub === 'renommer') {
      await i.channel.setName(i.options.getString('nom').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 90) || 'ticket').catch(() => {});
      await log('ticket', 'Ticket renommé', { actor: i.user.id, details: `<#${i.channelId}>` });
      return i.reply({ content: '✅ Ticket renommé.', flags: EPH });
    }
    const user = i.options.getUser('membre');
    if (sub === 'ajouter') {
      await i.channel.permissionOverwrites.edit(user.id, MEMBER_PERMS);
      await log('ticket', 'Membre ajouté au ticket', { actor: i.user.id, details: `<@${user.id}> → <#${i.channelId}>` });
      return i.reply({ content: `✅ <@${user.id}> a été ajouté au ticket.`, allowedMentions: { users: [user.id] } });
    }
    if (user.id === t.user_id) return deny(i, 'Impossible de retirer le créateur du ticket.');
    await i.channel.permissionOverwrites.delete(user.id).catch(() => {});
    await log('ticket', 'Membre retiré du ticket', { actor: i.user.id, details: `<@${user.id}> ✖ <#${i.channelId}>` });
    return i.reply({ content: `✅ <@${user.id}> a été retiré du ticket.` });
  },
}, {
  data: new SlashCommandBuilder().setName('convocation').setDescription('Convoquer un membre dans un salon privé (staff)').setDMPermission(false)
    .addUserOption((o) => o.setName('membre').setDescription('Membre convoqué').setRequired(true))
    .addStringOption((o) => o.setName('motif').setDescription('Motif de la convocation').setRequired(true).setMaxLength(500))
    .addStringOption((o) => o.setName('delai').setDescription('Délai / rendez-vous (ex : sous 24h, ce soir 21h)').setMaxLength(100)),
  async execute(i) {
    if (!(await guard(i, 'tickets.convoke'))) return;
    const user = i.options.getUser('membre'), motif = i.options.getString('motif'), delai = i.options.getString('delai');
    if (user.bot || user.id === i.user.id) return deny(i, 'Convocation impossible pour ce membre.');
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    if (!member) return deny(i, 'Ce membre n’est pas sur le serveur.');
    await i.deferReply({ flags: EPH });
    const embed = new EmbedBuilder().setColor(0xe74c3c).setTitle('⚖️ Convocation')
      .setDescription(`<@${user.id}>, vous êtes convoqué(e) par <@${i.user.id}>.\nMerci de répondre dans ce salon.`)
      .addFields({ name: 'Convoqué(e)', value: `<@${user.id}>`, inline: true }, { name: 'Convoqué par', value: `<@${i.user.id}>`, inline: true },
        { name: 'Motif', value: motif }, ...(delai ? [{ name: 'Délai', value: delai }] : [])).setTimestamp();
    try {
      const ch = await createTicket({ guild: i.guild, client: i.client, user, key: 'convocation', openedBy: i.user.id,
        extraUserIds: [i.user.id], embed, content: `<@${user.id}> <@${i.user.id}>` });
      await user.send(`⚖️ Vous avez été **convoqué(e)** sur **${i.guild.name}** par ${i.user.tag}.\nMotif : ${motif}\nSalon : ${ch.url}`).catch(() => {});
      await i.editReply(`✅ Convocation envoyée : <#${ch.id}>`);
    } catch (e) { await i.editReply(`❌ ${e.message}`); }
  },
}, {
  data: new SlashCommandBuilder().setName('ticketpanel').setDescription('Publier le panneau de tickets (OWNER / CO-OWNER)').setDMPermission(false),
  async execute(i) {
    if (!hasOwnerRole(i.member)) return i.reply({ content: '⛔ Réservé aux OWNER / CO-OWNER.', flags: EPH });
    try {
      const msg = await sendPanel(i.client);
      await log('ticket', 'Panneau publié', { actor: i.user.id, details: msg.url });
      await i.reply({ content: `✅ Panneau publié : ${msg.url}`, flags: EPH });
    } catch (e) { await i.reply({ content: `❌ Salon ${config.ticket.channelId} inaccessible : ${e.message}`, flags: EPH }); }
  },
}];

/* ---------- Transcript ---------- */
async function buildTranscript(channel) {
  const all = []; let before;
  for (let n = 0; n < 50; n++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    all.push(...batch.values()); before = batch.last().id;
  }
  all.reverse();
  const rows = all.map((m) => {
    const att = [...m.attachments.values()].map((a) => `<div class="att">📎 <a href="${esc(a.url)}">${esc(a.name)}</a></div>`).join('');
    const emb = m.embeds.map((e) => `<div class="emb"><b>${esc(e.title || '')}</b> ${esc(e.description || '')}</div>`).join('');
    return `<div class="m"><img src="${esc(m.author.displayAvatarURL({ size: 64 }))}"><div><b>${esc(m.author.tag)}</b> <span>${m.createdAt.toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}</span><div class="c">${esc(m.content)}</div>${emb}${att}</div></div>`;
  }).join('\n');
  const html = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Transcript #${esc(channel.name)}</title><style>
body{background:#0b0d12;color:#dbe1ee;font:14px Inter,Arial,sans-serif;max-width:900px;margin:30px auto;padding:0 16px}h1{color:#2f6bff}
.m{display:flex;gap:10px;margin:12px 0}.m img{width:36px;height:36px;border-radius:50%}.m span{color:#7b86a0;font-size:12px}
.c{white-space:pre-wrap}.emb{border-left:3px solid #2f6bff;padding:4px 8px;margin-top:4px;background:#12161f}a{color:#5b8cff}</style>
<h1>Transcript — #${esc(channel.name)}</h1><p>${all.length} message(s) — généré le ${new Date().toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}</p>${rows}</html>`;
  return new AttachmentBuilder(Buffer.from(html, 'utf8'), { name: `transcript-${channel.name}.html` });
}

async function sendToLog(client, content, file) {
  const id = config.logChannels.ticket || config.logChannels.default;
  if (!id) return;
  const ch = await client.channels.fetch(id).catch(() => null);
  if (ch) await ch.send({ content, files: [file] }).catch((e) => console.error('[transcript]', e.message));
}

/* ---------- Création (bouton du panneau, /ticket creer, /convocation) ---------- */
async function createTicket({ guild, client, user, key, openedBy, extraUserIds = [], embed = null, content = null }) {
  const cat = CATS[key];
  const safe = user.username.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'membre';
  const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
  const overwrites = [
    { id: guild.id, deny: [P.ViewChannel] },
    { id: user.id, allow },
    ...extraUserIds.filter((id) => id !== user.id).map((id) => ({ id, allow })),
    { id: client.user.id, allow: [...allow, P.ManageChannels, P.ManageMessages] },
    ...ticketRoleIds().filter((r) => guild.roles.cache.has(r)).map((r) => ({ id: r, allow: [...allow, P.ManageMessages] })),
  ];
  const channel = await guild.channels.create({
    name: `${key === 'convocation' ? 'convoc' : key}-${safe}`.slice(0, 90), type: ChannelType.GuildText,
    parent: config.ticket.categoryId || undefined, topic: `Ticket ${cat.label} — ${user.tag} (${user.id})`,
    permissionOverwrites: overwrites, reason: `Ticket ${cat.label} : ${user.tag}`,
  });
  db.prepare('INSERT INTO tickets(channel_id,user_id,category,status,created_at) VALUES(?,?,?,?,?)').run(channel.id, user.id, key, 'open', Date.now());
  const e = embed || new EmbedBuilder().setColor(M.color).setTitle(fill(M.welcomeTitle, { category: cat.label }))
    .setDescription(fill(M.welcome[key], { user: `<@${user.id}>` })).setTimestamp();
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket:close').setLabel('Fermer le ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger));
  const pingRoles = [config.roles.owner, config.roles.coOwner];
  await channel.send({
    content: content || `<@${user.id}> ${pingRoles.map((r) => `<@&${r}>`).join(' ')}`, embeds: [e], components: [row],
    allowedMentions: { users: [user.id, ...extraUserIds], roles: key === 'convocation' ? [] : pingRoles },
  });
  await log('ticket', key === 'convocation' ? 'Convocation créée' : 'Ticket créé', {
    actor: openedBy, details: `Catégorie : ${cat.label}\nMembre : <@${user.id}>\nSalon : <#${channel.id}>`,
  });
  return channel;
}

async function open(i, key) {
  if (!CATS[key] || CATS[key].panel === false) return;
  const ex = db.prepare("SELECT * FROM tickets WHERE user_id=? AND status='open' AND category<>'convocation'").get(i.user.id);
  if (ex) {
    if (i.guild.channels.cache.has(ex.channel_id)) return i.reply({ content: `❌ Vous avez déjà un ticket ouvert : <#${ex.channel_id}>`, flags: EPH });
    db.prepare("UPDATE tickets SET status='deleted' WHERE id=?").run(ex.id);
  }
  await i.deferReply({ flags: EPH });
  try {
    const channel = await createTicket({ guild: i.guild, client: i.client, user: i.user, key, openedBy: i.user.id });
    await i.editReply(`✅ Votre ticket : <#${channel.id}>`);
  } catch (e) { await i.editReply(`❌ Création impossible : ${e.message}`); }
}

/* ---------- Boutons ---------- */
async function handleButton(i) {
  const [, action, arg] = i.customId.split(':');
  if (action === 'open') return open(i, arg);

  const t = getTicket(i.channelId);
  if (!t) return i.reply({ content: '❌ Ce salon n’est pas un ticket enregistré.', flags: EPH });
  const canManage = hasPerm(i.member, 'tickets.manage');
  const allowed = action === 'close' ? canManage || (i.user.id === t.user_id && t.category !== 'convocation')
    : action === 'transcript' ? canManage || hasPerm(i.member, 'tickets.transcripts') : canManage;
  if (!allowed) return i.reply({ content: '⛔ Action réservée au staff.', flags: EPH });

  if (action === 'close') {
    if (t.status !== 'open') return i.reply({ content: 'Ticket déjà fermé.', flags: EPH });
    await i.deferReply();
    db.prepare("UPDATE tickets SET status='closed', closed_at=?, closed_by=? WHERE id=?").run(Date.now(), i.user.id, t.id);
    await i.channel.permissionOverwrites.edit(t.user_id, { ViewChannel: false, SendMessages: false }).catch(() => {});
    const file = await buildTranscript(i.channel);
    await sendToLog(i.client, `📄 Transcript du ticket **#${i.channel.name}** (fermé par <@${i.user.id}>)`, file);
    const owner = await i.client.users.fetch(t.user_id).catch(() => null);
    if (owner) await owner.send({ content: `📄 Transcript de votre ticket sur **${i.guild.name}**`, files: [new AttachmentBuilder(file.attachment, { name: file.name })] }).catch(() => {});
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('ticket:reopen').setLabel('Réouvrir').setEmoji('🔓').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('ticket:transcript').setLabel('Transcript').setEmoji('📄').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('ticket:delete').setLabel('Supprimer').setEmoji('🗑️').setStyle(ButtonStyle.Danger));
    await log('ticket', 'Ticket fermé', { actor: i.user.id, details: `Salon : #${i.channel.name}\nCréateur : <@${t.user_id}>` });
    return i.editReply({ embeds: [new EmbedBuilder().setColor(0xe74c3c).setTitle('🔒 Ticket fermé').setDescription(`Fermé par <@${i.user.id}>. Le transcript a été archivé.`)], components: [row] });
  }

  if (action === 'reopen') {
    db.prepare("UPDATE tickets SET status='open', closed_at=NULL, closed_by=NULL WHERE id=?").run(t.id);
    await i.channel.permissionOverwrites.edit(t.user_id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true }).catch(() => {});
    await log('ticket', 'Ticket réouvert', { actor: i.user.id, details: `Salon : <#${i.channelId}>` });
    const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('ticket:close').setLabel('Fermer le ticket').setEmoji('🔒').setStyle(ButtonStyle.Danger));
    return i.reply({ content: `🔓 Ticket réouvert par <@${i.user.id}> — <@${t.user_id}>`, components: [row] });
  }

  if (action === 'transcript') {
    await i.deferReply({ flags: EPH });
    return i.editReply({ files: [await buildTranscript(i.channel)] });
  }

  if (action === 'delete') {
    await i.reply({ content: '🗑️ Suppression du ticket dans 5 secondes…' });
    const name = i.channel.name, channel = i.channel;
    const file = await buildTranscript(channel);
    await sendToLog(i.client, `📄 Transcript final du ticket **#${name}** (supprimé par <@${i.user.id}>)`, file);
    db.prepare("UPDATE tickets SET status='deleted', closed_at=COALESCE(closed_at,?), closed_by=? WHERE id=?").run(Date.now(), i.user.id, t.id);
    await log('ticket', 'Ticket supprimé', { actor: i.user.id, details: `Salon : #${name}\nCréateur : <@${t.user_id}>` });
    setTimeout(() => channel.delete(`Ticket supprimé par ${i.user.tag}`).catch(() => {}), 5000);
  }
}

/**
 * Ouvre un ticket « Support » depuis le formulaire du site, au nom du compte Discord connecté.
 * Si le membre a déjà un ticket ouvert, le message y est ajouté (pas de doublon).
 * Retourne { ok, channelId, existing } ou { ok:false, error: 'bot_offline' | 'not_in_guild' | 'discord_error' }.
 */
async function openFromWeb(client, userId, { subject, message }) {
  const guild = client?.guilds.cache.get(config.discord.guildId);
  if (!guild) return { ok: false, error: 'bot_offline' };
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return { ok: false, error: 'not_in_guild' };

  const embed = new EmbedBuilder().setColor(M.color).setTitle(`🌐 ${subject}`.slice(0, 250))
    .setDescription(String(message).slice(0, 3500))
    .addFields({ name: 'Envoyé depuis', value: 'Formulaire Support du site VAYRON', inline: true }, { name: 'Membre', value: `<@${userId}>`, inline: true })
    .setTimestamp();
  try {
    const ex = db.prepare("SELECT * FROM tickets WHERE user_id=? AND status='open' AND category<>'convocation'").get(userId);
    if (ex) {
      const ch = guild.channels.cache.get(ex.channel_id);
      if (ch) {
        await ch.send({ content: `💬 Nouveau message de <@${userId}> depuis le site :`, embeds: [embed], allowedMentions: { users: [userId] } });
        await log('ticket', 'Message du site ajouté à un ticket existant', { actor: userId, details: `Salon : <#${ch.id}>\nSujet : ${subject}` });
        return { ok: true, channelId: ch.id, existing: true };
      }
      db.prepare("UPDATE tickets SET status='deleted' WHERE id=?").run(ex.id);
    }
    const channel = await createTicket({ guild, client, user: member.user, key: 'support', openedBy: userId, embed,
      content: `<@${userId}> ${[config.roles.owner, config.roles.coOwner].map((r) => `<@&${r}>`).join(' ')}\nTicket ouvert depuis le site.` });
    return { ok: true, channelId: channel.id, existing: false };
  } catch (e) {
    console.error('[openFromWeb]', e.message);
    return { ok: false, error: 'discord_error' };
  }
}

module.exports = { commands, handleButton, createTicket, openFromWeb };
