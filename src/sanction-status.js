/** Statut d'une sanction, calculé (module pur). Une sanction n'est JAMAIS supprimée : elle peut être levée (revoked). */
const TYPES = ['warn', 'kick', 'ban', 'tempban', 'timeout', 'unban', 'untimeout'];
const TYPE_LABEL = { warn: 'Warn', kick: 'Kick', ban: 'Ban', tempban: 'Tempban', timeout: 'Timeout', unban: 'Unban', untimeout: 'Fin de timeout' };
const STATUS_LABEL = { active: 'Active', expired: 'Expirée', revoked: 'Annulée / levée', applied: 'Appliquée' };

function statusOf(s, now = Date.now()) {
  if (s.revoked_at) return 'revoked';
  if (s.type === 'ban') return 'active';
  if (s.type === 'tempban' || s.type === 'timeout') return s.expires_at && s.expires_at > now ? 'active' : 'expired';
  return 'applied';
}

/** Même logique, en SQL (pour filtrer/trier côté base). Paramètre attendu : now (ms). */
const STATUS_SQL = `CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
  WHEN type='ban' THEN 'active'
  WHEN type IN ('tempban','timeout') THEN CASE WHEN expires_at > ? THEN 'active' ELSE 'expired' END
  ELSE 'applied' END`;

module.exports = { TYPES, TYPE_LABEL, STATUS_LABEL, statusOf, STATUS_SQL };
