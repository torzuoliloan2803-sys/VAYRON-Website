/** Permissions du staff (module pur). OWNER / CO-OWNER ont tout ; les autres : permissions de leurs rôles staff (configurés sur le site) + éventuels ajustements individuels. */
const PERM_GROUPS = [
  { title: 'Sanctions', perms: {
    'sanctions.view': 'Consulter l’historique des sanctions', 'sanctions.warn': 'WARN', 'sanctions.kick': 'KICK', 'sanctions.ban': 'BAN',
    'sanctions.tempban': 'TEMPBAN', 'sanctions.timeout': 'TIMEOUT', 'sanctions.unban': 'UNBAN / fin de timeout', 'sanctions.revoke': 'Lever / annuler une sanction' } },
  { title: 'Historique & suivi', perms: {
    'history.manage': 'Ajouter des notes à l’historique', 'history.export': 'Exporter l’historique (CSV)', 'logs.view': 'Voir les logs', 'stats.view': 'Voir les statistiques' } },
  { title: 'Membres & rôles', perms: {
    'members.view': 'Consulter les membres', 'members.roles': 'Ajouter / retirer des rôles à un membre' } },
  { title: 'Salons & messages', perms: {
    'messages.clear': 'Supprimer des messages dans un salon', 'messages.clear_member': 'Supprimer les messages d’un membre',
    'channels.clearall': 'Vider un salon (suppression + recréation)', 'announce.send': 'Publier des annonces', 'polls.create': 'Créer des sondages' } },
  { title: 'Tickets', perms: {
    'tickets.manage': 'Gérer les tickets (ouvrir, ajouter/retirer, rouvrir, supprimer, fermer)', 'tickets.convoke': 'Créer des convocations', 'tickets.transcripts': 'Consulter les transcripts' } },
  { title: 'Événements', perms: { 'giveaways.manage': 'Gérer les giveaways' } },
  { title: 'Application VAYRON', perms: { 'app.staff': 'Accéder au panel staff de l’application VAYRON' } },
  { title: 'Absences', perms: {
    'absences.view': 'Voir toutes les absences et le calendrier', 'absences.reasons': 'Voir les motifs des absences', 'absences.manage': 'Corriger / clôturer les absences des autres' } },
];
const PERMS = Object.assign({}, ...PERM_GROUPS.map((g) => g.perms));
const ALL = Object.keys(PERMS);

const TITLE_PRESETS = ['Fondateur', 'Co-fondateur', 'Responsable staff', 'Administrateur', 'Modérateur', 'Support', 'Helper'];

const SUPPORT = ['sanctions.view', 'sanctions.warn', 'members.view', 'tickets.manage', 'tickets.transcripts', 'polls.create'];
const MODO = [...SUPPORT, 'sanctions.kick', 'sanctions.timeout', 'sanctions.unban', 'messages.clear', 'messages.clear_member', 'history.manage', 'tickets.convoke', 'absences.view'];
const ADMIN = [...MODO, 'sanctions.ban', 'sanctions.tempban', 'sanctions.revoke', 'history.export', 'logs.view', 'stats.view', 'members.roles', 'announce.send', 'giveaways.manage'];
const RESP = [...ADMIN, 'absences.reasons', 'absences.manage'];
/** Modèles de départ (modifiables ensuite, permission par permission). */
const ROLE_TEMPLATES = {
  support: { label: 'Support (simple)', perms: SUPPORT },
  moderator: { label: 'Modérateur', perms: MODO },
  admin: { label: 'Administrateur', perms: ADMIN },
  manager: { label: 'Responsable staff', perms: RESP },
  founder: { label: 'Fondateur (toutes les permissions)', perms: ALL },
};

const split = (csv) => String(csv || '').split(',').map((s) => s.trim()).filter((p) => PERMS[p]);

/** owner → tout. Membre d'un rôle staff → union des permissions de ses rôles + ajustements individuels. Sinon → rien. */
function resolvePerms({ isOwner, isStaffRole, stored, rolePerms = [] }) {
  if (isOwner) return new Set(ALL);
  if (!isStaffRole) return new Set();
  return new Set([...split(stored), ...rolePerms.flatMap(split)]);
}

const SANCTION_PERM = { warn: 'sanctions.warn', kick: 'sanctions.kick', ban: 'sanctions.ban', tempban: 'sanctions.tempban', timeout: 'sanctions.timeout', unban: 'sanctions.unban', untimeout: 'sanctions.unban' };

module.exports = { PERMS, PERM_GROUPS, ALL, TITLE_PRESETS, ROLE_TEMPLATES, resolvePerms, SANCTION_PERM };
