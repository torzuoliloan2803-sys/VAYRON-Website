const { SlashCommandBuilder, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ChannelType, PermissionFlagsBits, MessageFlags } = require('discord.js');
const config = require('../../config');
const { log } = require('../../logger');
const { hasOwnerRole, hasPerm } = require('../../permissions');
const { guard, deny } = require('./moderation');

const EPH = MessageFlags.Ephemeral;
const NUM = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];

const commands = [
  {
    data: new SlashCommandBuilder().setName('annonce').setDescription('Publier une annonce (une fenêtre s’ouvre pour le texte)').setDMPermission(false)
      .addChannelOption((o) => o.setName('salon').setDescription('Salon (défaut : actuel)').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
      .addStringOption((o) => o.setName('ping').setDescription('Mention (@everyone / @here : OWNER / CO-OWNER)').addChoices(
        { name: 'Aucune', value: 'none' }, { name: '@everyone', value: 'everyone' }, { name: '@here', value: 'here' }))
      .addRoleOption((o) => o.setName('role').setDescription('Rôle à mentionner'))
      .addStringOption((o) => o.setName('couleur').setDescription('Couleur hex, ex : 2f6bff').setMinLength(6).setMaxLength(7)),
    async execute(i) {
      if (!(await guard(i, 'announce.send'))) return;
      const ping = i.options.getString('ping') || 'none';
      if (ping !== 'none' && !hasOwnerRole(i.member)) return deny(i, '@everyone / @here sont réservés aux OWNER / CO-OWNER.');
      const ch = i.options.getChannel('salon') || i.channel;
      const role = i.options.getRole('role');
      const color = (i.options.getString('couleur') || '').replace('#', '');
      const modal = new ModalBuilder().setCustomId(`annonce:${ch.id}:${ping}:${role?.id || '0'}:${/^[0-9a-fA-F]{6}$/.test(color) ? color : 'x'}`).setTitle('Nouvelle annonce')
        .addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('titre').setLabel('Titre').setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(true)),
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('texte').setLabel('Message').setStyle(TextInputStyle.Paragraph).setMaxLength(3500).setRequired(true)));
      await i.showModal(modal);
    },
  },
  {
    data: new SlashCommandBuilder().setName('sondage').setDescription('Créer un sondage').setDMPermission(false)
      .addStringOption((o) => o.setName('question').setDescription('Question').setRequired(true).setMaxLength(250))
      .addStringOption((o) => o.setName('option1').setDescription('Option 1').setRequired(true).setMaxLength(100))
      .addStringOption((o) => o.setName('option2').setDescription('Option 2').setRequired(true).setMaxLength(100))
      .addStringOption((o) => o.setName('option3').setDescription('Option 3').setMaxLength(100))
      .addStringOption((o) => o.setName('option4').setDescription('Option 4').setMaxLength(100))
      .addStringOption((o) => o.setName('option5').setDescription('Option 5').setMaxLength(100)),
    async execute(i) {
      if (!(await guard(i, 'polls.create'))) return;
      const opts = [1, 2, 3, 4, 5].map((n) => i.options.getString(`option${n}`)).filter(Boolean);
      const e = new EmbedBuilder().setColor(config.messages.color).setTitle(`📊 ${i.options.getString('question')}`)
        .setDescription(opts.map((o, k) => `${NUM[k]} ${o}`).join('\n')).setFooter({ text: `Sondage de ${i.user.tag}` }).setTimestamp();
      const msg = await i.reply({ embeds: [e], withResponse: true }).then((r) => r.resource?.message).catch(() => null) || await i.fetchReply();
      for (let k = 0; k < opts.length; k++) await msg.react(NUM[k]).catch(() => {});
      await log('moderation', 'Sondage créé', { actor: i.user.id, details: i.options.getString('question') });
    },
  },
  {
    data: new SlashCommandBuilder().setName('userinfo').setDescription('Informations sur un membre').setDMPermission(false)
      .addUserOption((o) => o.setName('membre').setDescription('Membre (défaut : vous)')),
    async execute(i) {
      const user = i.options.getUser('membre') || i.user;
      const m = await i.guild.members.fetch(user.id).catch(() => null);
      const e = new EmbedBuilder().setColor(config.messages.color).setTitle(user.tag).setThumbnail(user.displayAvatarURL({ size: 256 }))
        .addFields({ name: 'ID', value: user.id, inline: true },
          { name: 'Compte créé', value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
          ...(m ? [{ name: 'A rejoint', value: `<t:${Math.floor(m.joinedTimestamp / 1000)}:R>`, inline: true },
            { name: 'Rôles', value: m.roles.cache.filter((r) => r.id !== i.guild.id).map((r) => `<@&${r.id}>`).join(' ').slice(0, 1000) || '—' }] : []));
      await i.reply({ embeds: [e], flags: EPH });
    },
  },
  {
    data: new SlashCommandBuilder().setName('ping').setDescription('Latence du bot'),
    async execute(i) { await i.reply({ content: `🏓 Pong ! ${Math.round(i.client.ws.ping)} ms`, flags: EPH }); },
  },
];

/** Soumission de la fenêtre /annonce — les droits sont revérifiés ici (le customId vient du client). */
async function handleModal(i) {
  const [, chId, ping, roleId, color] = i.customId.split(':');
  if (!hasPerm(i.member, 'announce.send')) return i.reply({ content: '⛔ Non autorisé.', flags: EPH });
  if (ping !== 'none' && !hasOwnerRole(i.member)) return i.reply({ content: '⛔ @everyone / @here sont réservés aux OWNER / CO-OWNER.', flags: EPH });
  const ch = await i.guild.channels.fetch(chId).catch(() => null);
  if (!ch || !ch.isTextBased()) return i.reply({ content: '❌ Salon introuvable.', flags: EPH });
  const e = new EmbedBuilder().setColor(color === 'x' ? config.messages.color : parseInt(color, 16))
    .setTitle(i.fields.getTextInputValue('titre')).setDescription(i.fields.getTextInputValue('texte')).setFooter({ text: `Annonce par ${i.user.tag}` }).setTimestamp();
  const mention = ping === 'everyone' ? '@everyone' : ping === 'here' ? '@here' : roleId !== '0' ? `<@&${roleId}>` : '';
  if (roleId !== '0' && ping === 'none' && !i.guild.roles.cache.get(roleId)?.mentionable && !hasOwnerRole(i.member))
    return i.reply({ content: '⛔ Ce rôle n’est pas mentionnable.', flags: EPH });
  try {
    await ch.send({ content: mention || undefined, embeds: [e], allowedMentions: { parse: ping === 'none' ? [] : ['everyone'], roles: roleId !== '0' ? [roleId] : [] } });
  } catch (err) { return i.reply({ content: `❌ Envoi impossible : ${err.message}`, flags: EPH }); }
  await log('moderation', 'Annonce publiée', { actor: i.user.id, details: `Salon : <#${ch.id}>\nTitre : ${i.fields.getTextInputValue('titre')}` });
  await i.reply({ content: `✅ Annonce publiée dans <#${ch.id}>.`, flags: EPH });
}

module.exports = { commands, handleModal };
