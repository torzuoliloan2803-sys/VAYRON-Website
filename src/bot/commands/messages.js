const crypto = require('crypto');
const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const config = require('../../config');
const db = require('../../db');
const { log } = require('../../logger');
const { hasPerm } = require('../../permissions');
const { guard, deny } = require('./moderation');

const EPH = MessageFlags.Ephemeral;
const pending = new Map(); // confirmations /clearall en attente

/** Supprime jusqu'à `count` messages (de moins de 14 jours, non épinglés), éventuellement d'un seul auteur. */
async function purge(channel, count, authorId = null) {
  const minTs = Date.now() - 14 * 864e5 + 60_000;
  let deleted = 0, before = null, scanned = 0;
  while (deleted < count && scanned < 1000) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    scanned += batch.size;
    before = batch.last().id;
    const eligible = [...batch.values()]
      .filter((m) => m.createdTimestamp > minTs && !m.pinned && (!authorId || m.author.id === authorId))
      .slice(0, count - deleted);
    if (eligible.length) deleted += (await channel.bulkDelete(eligible, true)).size;
    if (batch.last().createdTimestamp <= minTs) break;
  }
  return deleted;
}

const protectedChannelIds = () => [config.ticket.channelId, ...Object.values(config.logChannels)].filter(Boolean);

const commands = [
  {
    data: new SlashCommandBuilder().setName('clear').setDescription('Supprimer des messages dans ce salon').setDMPermission(false)
      .addIntegerOption((o) => o.setName('nombre').setDescription('Nombre de messages (1-500)').setMinValue(1).setMaxValue(500).setRequired(true)),
    async execute(i) {
      if (!(await guard(i, 'messages.clear'))) return;
      await i.deferReply({ flags: EPH });
      const n = await purge(i.channel, i.options.getInteger('nombre'));
      await log('moderation', 'Clear', { actor: i.user.id, details: `${n} message(s) supprimé(s) dans <#${i.channelId}>` });
      await i.editReply(`🧹 ${n} message(s) supprimé(s). (Les messages de plus de 14 jours ou épinglés sont ignorés.)`);
    },
  },
  {
    data: new SlashCommandBuilder().setName('clear_member').setDescription('Supprimer les messages d’un membre dans ce salon').setDMPermission(false)
      .addUserOption((o) => o.setName('membre').setDescription('Membre').setRequired(true))
      .addIntegerOption((o) => o.setName('nombre').setDescription('Nombre de messages (1-500)').setMinValue(1).setMaxValue(500).setRequired(true)),
    async execute(i) {
      if (!(await guard(i, 'messages.clear_member'))) return;
      await i.deferReply({ flags: EPH });
      const user = i.options.getUser('membre');
      const n = await purge(i.channel, i.options.getInteger('nombre'), user.id);
      await log('moderation', 'Clear membre', { actor: i.user.id, details: `${n} message(s) de <@${user.id}> supprimé(s) dans <#${i.channelId}>` });
      await i.editReply(`🧹 ${n} message(s) de <@${user.id}> supprimé(s) (parmi les 1000 derniers, hors > 14 jours).`);
    },
  },
  {
    data: new SlashCommandBuilder().setName('clearall').setDescription('Vider ce salon en le recréant à l’identique').setDMPermission(false),
    async execute(i) {
      if (!(await guard(i, 'channels.clearall'))) return;
      const ch = i.channel;
      if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(ch.type)) return deny(i, 'Cette commande ne fonctionne que dans un salon textuel.');
      const isTicket = db.prepare('SELECT 1 FROM tickets WHERE channel_id=?').get(ch.id);
      if (protectedChannelIds().includes(ch.id) || isTicket)
        return deny(i, 'Ce salon est protégé (panneau de tickets, logs ou ticket) : sa recréation casserait leur configuration.');
      const token = crypto.randomBytes(8).toString('hex');
      pending.set(token, { channelId: ch.id, userId: i.user.id, exp: Date.now() + 60_000 });
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`clearall:yes:${token}`).setLabel('Confirmer la suppression').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`clearall:no:${token}`).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
      );
      await i.reply({
        content: `⚠️ **Attention** : <#${ch.id}> va être **supprimé puis recréé** (même nom, position, catégorie, permissions, sujet, slowmode). **Tous les messages seront perdus définitivement.**\nConfirmez dans les 60 secondes.`,
        components: [row], flags: EPH,
      });
    },
  },
];

async function handleButton(i) {
  const [, action, token] = i.customId.split(':');
  const p = pending.get(token);
  if (!p || p.exp < Date.now()) { pending.delete(token); return i.update({ content: '⌛ Confirmation expirée.', components: [] }); }
  if (i.user.id !== p.userId || !hasPerm(i.member, 'channels.clearall')) return i.reply({ content: '⛔ Action non autorisée.', flags: EPH });
  pending.delete(token);
  if (action === 'no') return i.update({ content: '❎ Annulé.', components: [] });

  await i.update({ content: '⏳ Recréation du salon…', components: [] });
  const old = await i.guild.channels.fetch(p.channelId).catch(() => null);
  if (!old) return i.editReply('❌ Salon introuvable.');
  const reason = `/clearall par ${i.user.tag}`;
  const pos = old.rawPosition;
  const data = {
    name: old.name, type: old.type, topic: old.topic ?? undefined, nsfw: old.nsfw,
    rateLimitPerUser: old.rateLimitPerUser, parent: old.parentId ?? undefined,
    defaultAutoArchiveDuration: old.defaultAutoArchiveDuration ?? undefined,
    defaultThreadRateLimitPerUser: old.defaultThreadRateLimitPerUser ?? undefined,
    permissionOverwrites: old.permissionOverwrites.cache.map((o) => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })),
    reason,
  };
  try {
    const fresh = await i.guild.channels.create(data);   // 1) création AVANT suppression : rien n'est perdu en cas d'échec
    await old.delete(reason);                            // 2) suppression de l'ancien
    await fresh.setPosition(pos).catch(() => {});        // 3) même position
    await log('moderation', 'Clearall', { actor: i.user.id, details: `Salon #${old.name} recréé (ancien ID ${old.id} → nouveau ${fresh.id})` });
    await i.editReply(`✅ Salon recréé : <#${fresh.id}>`);
  } catch (e) {
    await i.editReply(`❌ Échec : ${e.message}`);
  }
}

module.exports = { commands, handleButton, purge, protectedChannelIds };
