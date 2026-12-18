const { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const licenses = require('../../licenses');
const { log } = require('../../logger');
const { guard, deny } = require('./moderation');
const config = require('../../config');

const EPH = MessageFlags.Ephemeral;
const keyOpt = (o) => o.setName('cle').setDescription('Clé VAYR-XXXXX-XXXXX-XXXXX-XXXXX').setRequired(true);
const ts = (d) => (d ? `<t:${Math.floor(new Date(d).getTime() / 1000)}:f>` : '—');

const commands = [{
  data: new SlashCommandBuilder().setName('key').setDescription('Gérer les clés de licence (OWNER / CO-OWNER)').setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName('generer').setDescription('Générer une clé manuellement')
      .addStringOption((o) => o.setName('duree').setDescription('Durée').setRequired(true).addChoices(
        { name: 'Usage unique', value: 'one_time' }, { name: '1 semaine', value: 'week' }, { name: '1 mois', value: 'month' }, { name: 'À vie', value: 'lifetime' }))
      .addUserOption((o) => o.setName('membre').setDescription('Envoyer la clé en MP à ce membre'))
      .addStringOption((o) => o.setName('note').setDescription('Note interne').setMaxLength(200)))
    .addSubcommand((s) => s.setName('info').setDescription('Infos d’une clé').addStringOption(keyOpt))
    .addSubcommand((s) => s.setName('reset_hwid').setDescription('Délier la clé de son PC (re-liaison au prochain usage)').addStringOption(keyOpt))
    .addSubcommand((s) => s.setName('revoquer').setDescription('Révoquer une clé').addStringOption(keyOpt))
    .addSubcommand((s) => s.setName('restaurer').setDescription('Réactiver une clé révoquée').addStringOption(keyOpt)),
  async execute(i) {
    if (!(await guard(i, true))) return;
    if (!licenses.enabled()) return deny(i, 'Supabase n’est pas configuré (SUPABASE_URL / SUPABASE_SERVICE_KEY).');
    const sub = i.options.getSubcommand();
    await i.deferReply({ flags: EPH });
    try {
      if (sub === 'generer') {
        const user = i.options.getUser('membre');
        const lic = await licenses.createLicense({ type: i.options.getString('duree'), discordId: user?.id || null, productName: 'Clé manuelle', note: i.options.getString('note') || `Générée par ${i.user.tag}` });
        let dm = '';
        if (user) dm = (await user.send(`🔑 Votre clé VAYRON (${licenses.TYPES[lic.type]}) : \`${lic.key}\`\nElle se lie au PC du premier appareil qui l'utilise.`).then(() => true).catch(() => false)) ? '\n📨 Envoyée en MP.' : '\n⚠️ MP impossible (messages privés fermés).';
        await log('moderation', 'Clé générée manuellement', { actor: i.user.id, details: `${licenses.TYPES[lic.type]}${user ? ` — pour <@${user.id}>` : ''}\n${lic.key.slice(0, 10)}…` });
        return i.editReply(`✅ Clé **${licenses.TYPES[lic.type]}** : \`${lic.key}\`${dm}`);
      }
      const key = i.options.getString('cle');
      if (!licenses.validKey(key)) return i.editReply('❌ Format de clé invalide.');
      let l;
      if (sub === 'info') l = await licenses.getLicense(key);
      else if (sub === 'reset_hwid') l = await licenses.resetHwid(key);
      else if (sub === 'revoquer') l = await licenses.revokeLicense(key);
      else l = await licenses.restoreLicense(key);
      if (!l) return i.editReply('❌ Clé introuvable.');
      if (sub !== 'info') await log('moderation', `Clé : ${sub}`, { actor: i.user.id, details: `${l.key.slice(0, 10)}… (${l.discord_id ? `<@${l.discord_id}>` : 'sans propriétaire'})` });
      const e = new EmbedBuilder().setColor(l.status === 'active' ? 0x22c55e : 0xef4444).setTitle(`🔑 ${l.key}`).addFields(
        { name: 'Type', value: licenses.TYPES[l.type], inline: true }, { name: 'Statut', value: l.status === 'active' ? 'Active' : 'Révoquée', inline: true },
        { name: 'Propriétaire', value: l.discord_id ? `<@${l.discord_id}>` : '—', inline: true },
        { name: 'HWID', value: l.hwid ? `\`${l.hwid.slice(0, 10)}…\`` : 'Non lié', inline: true }, { name: 'Utilisée', value: l.used ? 'Oui' : 'Non', inline: true },
        { name: '1re activation', value: ts(l.activated_at), inline: true }, { name: 'Expiration', value: l.type === 'lifetime' ? 'Jamais' : ts(l.expires_at), inline: true },
        { name: 'Produit', value: l.product_name || '—', inline: true });
      return i.editReply({ content: sub === 'reset_hwid' ? '✅ HWID délié.' : sub === 'revoquer' ? '✅ Clé révoquée.' : sub === 'restaurer' ? '✅ Clé réactivée.' : undefined, embeds: [e] });
    } catch (e) { return i.editReply(`❌ ${e.message}`); }
  },
}];

module.exports = { commands };
