const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const db = require('../../db');
const { log } = require('../../logger');
const { isStaff, hasOwnerRole, hasPerm } = require('../../permissions');
const { SANCTION_PERM } = require('../../staffperms');
const { parseDuration, formatDuration } = require('../../utils');
const core = require('../../moderation-core');
const { statusOf, TYPE_LABEL, STATUS_LABEL } = require('../../sanction-status');

const EPH = MessageFlags.Ephemeral;
const COLORS = { ban: 0xe74c3c, tempban: 0xe67e22, kick: 0xf39c12, warn: 0xf1c40f, timeout: 0x9b59b6, unban: 0x22c55e, untimeout: 0x22c55e };

const deny = (i, msg) => i.reply({ content: `❌ ${msg}`, flags: EPH }).then(() => false);

/** Vérification serveur des rôles à chaque exécution. */
/** arg : true = OWNER/CO-OWNER uniquement ; 'permission' = permission configurée sur le site ; absent = tout membre du staff. */
async function guard(i, arg = null) {
  const ok = arg === true ? hasOwnerRole(i.member) : typeof arg === 'string' ? hasPerm(i.member, arg) : isStaff(i.member);
  if (ok) return true;
  await i.reply({ content: '⛔ Vous n’avez pas la permission d’utiliser cette commande.', flags: EPH });
  await log('security', 'Commande refusée', { actor: i.user.id, details: `/${i.commandName}` });
  return false;
}

const userOpt = (o) => o.setName('membre').setDescription('Membre concerné').setRequired(true);
const reasonOpt = (o) => o.setName('motif').setDescription('Motif').setRequired(true).setMaxLength(500);
const durOpt = (o) => o.setName('duree').setDescription('Durée : 30m, 12h, 7d, 2w').setRequired(true);

/** Commande de sanction : tout passe par le cœur de modération (même chemin que le panel). */
function sanctionCommand({ name, description, perm, type, duration = false, extra = (b) => b }) {
  const b = new SlashCommandBuilder().setName(name).setDescription(description).setDMPermission(false).addUserOption(userOpt);
  if (duration) b.addStringOption(durOpt);
  b.addStringOption(reasonOpt);
  extra(b);
  return {
    data: b,
    async execute(i) {
      if (!(await guard(i, SANCTION_PERM[type]))) return;
      let durationMs = null;
      if (duration) { durationMs = parseDuration(i.options.getString('duree')); if (!durationMs) return deny(i, 'Durée invalide. Exemples : `30m`, `12h`, `7d`, `2w`.'); }
      await i.deferReply();
      const user = i.options.getUser('membre'), reason = i.options.getString('motif');
      const res = await core.execute(i.client, { type, targetId: user.id, moderatorId: i.user.id, reason, durationMs, source: 'discord', purgeDays: i.options.getInteger('purge_jours') || 0 });
      if (!res.ok) return i.editReply({ content: `❌ ${res.error}` });
      const e = new EmbedBuilder().setColor(COLORS[type]).setTitle(`${TYPE_LABEL[type].toUpperCase()} — ${user.tag}`)
        .addFields({ name: 'Membre', value: `<@${user.id}>`, inline: true }, { name: 'Modérateur', value: `<@${i.user.id}>`, inline: true },
          ...(durationMs ? [{ name: 'Durée', value: formatDuration(durationMs), inline: true }] : []), { name: 'Motif', value: reason.slice(0, 1000) }, { name: 'ID sanction', value: `\`${res.code}\`` }).setTimestamp();
      await i.editReply({ embeds: [e] });
    },
  };
}

const commands = [
  sanctionCommand({ name: 'ban', description: 'Bannir un membre', perm: PermissionFlagsBits.BanMembers, type: 'ban',
    extra: (b) => b.addIntegerOption((o) => o.setName('purge_jours').setDescription('Jours de messages à supprimer (0-7)').setMinValue(0).setMaxValue(7)) }),
  sanctionCommand({ name: 'kick', description: 'Expulser un membre', perm: PermissionFlagsBits.KickMembers, type: 'kick' }),
  sanctionCommand({ name: 'warn', description: 'Avertir un membre', perm: PermissionFlagsBits.ModerateMembers, type: 'warn' }),
  sanctionCommand({ name: 'tempban', description: 'Bannir temporairement un membre', perm: PermissionFlagsBits.BanMembers, type: 'tempban', duration: true }),
  sanctionCommand({ name: 'timeout', description: 'Mettre un membre en sourdine (timeout)', perm: PermissionFlagsBits.ModerateMembers, type: 'timeout', duration: true }),
  sanctionCommand({ name: 'untimeout', description: 'Lever le timeout d’un membre', perm: PermissionFlagsBits.ModerateMembers, type: 'untimeout' }),
  sanctionCommand({ name: 'unban', description: 'Débannir un membre (ID Discord)', perm: PermissionFlagsBits.BanMembers, type: 'unban' }),
  {
    data: new SlashCommandBuilder().setName('clearsanction').setDescription('Lever les sanctions d’un membre — conservées dans l’historique').setDMPermission(false)
      .addUserOption(userOpt)
      .addStringOption((o) => o.setName('code').setDescription('ID d’une sanction précise (sinon : toutes les sanctions non levées)')),
    async execute(i) {
      if (!(await guard(i, 'sanctions.revoke'))) return;
      await i.deferReply({ flags: EPH });
      const user = i.options.getUser('membre'), c = i.options.getString('code');
      const rows = (c ? db.prepare('SELECT * FROM sanctions WHERE user_id=? AND code=?').all(user.id, c.trim().toUpperCase())
        : db.prepare('SELECT * FROM sanctions WHERE user_id=?').all(user.id)).filter((r) => !r.revoked_at && !['unban', 'untimeout'].includes(r.type));
      if (!rows.length) return i.editReply('❌ Aucune sanction active correspondante.');
      let ok = 0; const errs = [];
      for (const r of rows) { const res = await core.revokeSanction(i.client, { code: r.code, moderatorId: i.user.id, reason: 'Commande /clearsanction', source: 'discord' }); res.ok ? ok++ : errs.push(`\`${r.code}\` : ${res.error}`); }
      await i.editReply(`✅ ${ok} sanction(s) levée(s) (conservées dans l’historique).${errs.length ? `\n⚠️ ${errs.join('\n')}` : ''}`);
    },
  },
  {
    data: new SlashCommandBuilder().setName('casier').setDescription('Consulter l’historique des sanctions d’un membre').setDMPermission(false).addUserOption(userOpt),
    async execute(i) {
      if (!(await guard(i, 'sanctions.view'))) return;
      const user = i.options.getUser('membre');
      const rows = db.prepare('SELECT * FROM sanctions WHERE user_id=? ORDER BY created_at DESC').all(user.id);
      const embed = new EmbedBuilder().setColor(0x2f6bff).setTitle(`Casier de ${user.tag}`).setThumbnail(user.displayAvatarURL()).setTimestamp();
      if (!rows.length) embed.setDescription('✅ Casier vierge.');
      else {
        const count = (t) => rows.filter((r) => r.type === t).length;
        let desc = `**${rows.length}** entrée(s) — warns : ${count('warn')} · kicks : ${count('kick')} · bans : ${count('ban')} · tempbans : ${count('tempban')} · timeouts : ${count('timeout')}\n\n`;
        for (const r of rows.slice(0, 15)) {
          const line = `\`${r.code}\` **${TYPE_LABEL[r.type] || r.type}** · <t:${Math.floor(r.created_at / 1000)}:d> · par <@${r.moderator_id}> · *${STATUS_LABEL[statusOf(r)]}*` +
            `${r.duration_ms ? ` · ${formatDuration(r.duration_ms)}` : ''}\n└ ${r.reason.slice(0, 120)}\n`;
          if ((desc + line).length > 3900) break;
          desc += line;
        }
        if (rows.length > 15) desc += `\n… et ${rows.length - 15} autre(s) (voir le panel staff).`;
        embed.setDescription(desc);
      }
      await i.reply({ embeds: [embed], flags: EPH });
    },
  },
];

module.exports = { commands, guard, deny };
