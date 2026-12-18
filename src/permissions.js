const config = require('./config');
const db = require('./db');
const { ALL, resolvePerms } = require('./staffperms');

const ownerRoleIds = () => [config.roles.owner, config.roles.coOwner];

/** Rôles staff configurés depuis le site (table staff_roles), mis en cache 5 s. */
let cache = { exp: 0, rows: [] };
function dbStaffRoles() {
  if (cache.exp > Date.now()) return cache.rows;
  cache = { exp: Date.now() + 5000, rows: db.prepare('SELECT role_id, title, level, perms FROM staff_roles').all() };
  return cache.rows;
}
const invalidateStaffRoles = () => { cache.exp = 0; };

/** Tous les rôles qui donnent accès au panel / aux commandes staff : OWNER, CO-OWNER, rôles du .env, rôles configurés sur le site. */
const staffRoleIds = () => [...new Set([...ownerRoleIds(), ...config.roles.staff, ...dbStaffRoles().map((r) => r.role_id)])];
/** Rôles qui peuvent voir les salons de tickets : owners, rôles du .env, et rôles configurés avec « tickets.manage ». */
const ticketRoleIds = () => [...new Set([...ownerRoleIds(), ...config.roles.staff, ...dbStaffRoles().filter((r) => r.perms.split(',').includes('tickets.manage')).map((r) => r.role_id)])];

const hasOwnerRole = (member) => !!member && ownerRoleIds().some((id) => member.roles.cache.has(id));
const isStaff = (member) => !!member && staffRoleIds().some((id) => member.roles.cache.has(id));

/** Permissions réelles d'un membre (rôles Discord actuels + configuration du site). */
function permsOfMember(member) {
  if (!member) return new Set();
  if (hasOwnerRole(member)) return new Set(ALL);
  const stored = db.prepare('SELECT perms FROM staff_perms WHERE user_id=?').get(member.id)?.perms;
  const rolePerms = dbStaffRoles().filter((r) => member.roles.cache.has(r.role_id)).map((r) => r.perms);
  return resolvePerms({ isOwner: false, isStaffRole: isStaff(member), stored, rolePerms });
}
const hasPerm = (member, perm) => permsOfMember(member).has(perm);

module.exports = { ownerRoleIds, staffRoleIds, ticketRoleIds, hasOwnerRole, isStaff, permsOfMember, hasPerm, invalidateStaffRoles, dbStaffRoles };
