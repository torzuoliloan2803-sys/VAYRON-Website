// Tests d'intégration : base SQLite réelle (temporaire) + faux client Discord.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vayron-'));
Object.assign(process.env, { DATA_DIR: tmp, DISCORD_TOKEN: 'x', DISCORD_CLIENT_ID: '1', DISCORD_CLIENT_SECRET: 'x', GUILD_ID: '100000000000000000' });
const db = require('../src/db');
const core = require('../src/moderation-core');
const { statusOf, STATUS_SQL } = require('../src/sanction-status');

const GUILD = '100000000000000000', MOD = '200000000000000001', TARGET = '300000000000000001', OWNER = '900000000000000001';
let banned = null, calls = [];
const rank = (n) => ({ comparePositionTo: (o) => n - o.n, n });
const mkMember = (id, n) => ({ id, user: { tag: `u${id.slice(-3)}`, id }, roles: { highest: rank(n) }, kick: async () => calls.push('kick'), timeout: async (ms) => calls.push(['timeout', ms]) });
const members = { [MOD]: mkMember(MOD, 10), [TARGET]: mkMember(TARGET, 1) };
const guild = {
  id: GUILD, ownerId: OWNER, name: 'VAYRON',
  members: { me: { permissions: { has: () => true }, roles: { highest: rank(50) } },
    fetch: async (a) => { const id = typeof a === 'string' ? a : a.user; if (!members[id]) throw new Error('unknown'); return members[id]; },
    ban: async (id) => { calls.push(['ban', id]); banned = { user: { id } }; }, unban: async (id) => { calls.push(['unban', id]); banned = null; } },
  bans: { fetch: async () => banned },
};
const client = { guilds: { cache: { get: () => guild } }, users: { fetch: async (id) => ({ id, tag: `user${id.slice(-3)}`, send: async () => {} }) } };
const count = () => db.prepare('SELECT COUNT(*) n FROM sanctions').get().n;

test('warn : exécuté, enregistré, historisé, requête tracée', async () => {
  const r = await core.execute(client, { type: 'warn', targetId: TARGET, moderatorId: MOD, reason: 'spam', source: 'panel' });
  assert.ok(r.ok, r.error);
  const s = db.prepare('SELECT * FROM sanctions WHERE code=?').get(r.code);
  assert.equal(s.type, 'warn'); assert.equal(s.source, 'panel'); assert.equal(s.moderator_id, MOD); assert.ok(s.username);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sanction_events WHERE sanction_code=? AND action='created'").get(r.code).n, 1);
  assert.equal(db.prepare('SELECT status FROM sanction_requests WHERE sanction_code=?').get(r.code).status, 'ok');
});

test('ban puis unban : le ban est LEVÉ (jamais supprimé) et l’unban est tracé', async () => {
  const b = await core.execute(client, { type: 'ban', targetId: TARGET, moderatorId: MOD, reason: 'insultes', source: 'panel' });
  assert.ok(b.ok, b.error); assert.ok(calls.some((c) => c[0] === 'ban'));
  const dup = await core.execute(client, { type: 'ban', targetId: TARGET, moderatorId: MOD, reason: 'encore', source: 'panel' });
  assert.equal(dup.ok, false); assert.match(dup.error, /déjà banni/);
  assert.equal(db.prepare("SELECT status FROM sanction_requests WHERE type='ban' AND status='failed'").all().length, 1); // l'échec est enregistré

  const before = count();
  const u = await core.execute(client, { type: 'unban', targetId: TARGET, moderatorId: MOD, reason: 'appel accepté', source: 'panel' });
  assert.ok(u.ok, u.error); assert.equal(count(), before + 1);
  const old = db.prepare('SELECT * FROM sanctions WHERE code=?').get(b.code);
  assert.ok(old.revoked_at); assert.equal(statusOf(old), 'revoked'); assert.equal(old.revoked_by, MOD);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM sanction_events WHERE sanction_code=? AND action='revoked'").get(b.code).n, 1);
});

test('hiérarchie : impossible de sanctionner un rang supérieur, aucune ligne créée', async () => {
  members[TARGET] = mkMember(TARGET, 20); const before = count();
  const r = await core.execute(client, { type: 'kick', targetId: TARGET, moderatorId: MOD, reason: 'test', source: 'panel' });
  assert.equal(r.ok, false); assert.match(r.error, /rang/); assert.equal(count(), before);
  members[TARGET] = mkMember(TARGET, 1);
});

test('validation : durées et motifs', async () => {
  assert.match((await core.execute(client, { type: 'tempban', targetId: TARGET, moderatorId: MOD, reason: 'x', durationMs: 10, source: 'panel' })).error, /Durée/);
  assert.match((await core.execute(client, { type: 'timeout', targetId: TARGET, moderatorId: MOD, reason: 'x', durationMs: 40 * 864e5, source: 'panel' })).error, /Durée/);
  assert.match((await core.execute(client, { type: 'warn', targetId: TARGET, moderatorId: MOD, reason: '   ', source: 'panel' })).error, /Motif/);
  assert.match((await core.execute(client, { type: 'warn', targetId: 'abc', moderatorId: MOD, reason: 'x', source: 'panel' })).error, /ID/);
  assert.match((await core.execute(client, { type: 'warn', targetId: TARGET, moderatorId: OWNER, reason: 'x', source: 'panel' })).error, /introuvable/);
});

test('tempban + timeout : expiration enregistrée, statut calculé', async () => {
  const t = await core.execute(client, { type: 'tempban', targetId: TARGET, moderatorId: MOD, reason: 'flood', durationMs: 3600e3, source: 'discord' });
  assert.ok(t.ok, t.error);
  const s = db.prepare('SELECT * FROM sanctions WHERE code=?').get(t.code);
  assert.equal(s.active, 1); assert.ok(s.expires_at > Date.now()); assert.equal(statusOf(s), 'active');
  assert.equal(statusOf({ ...s, expires_at: Date.now() - 1 }), 'expired');
  await core.execute(client, { type: 'unban', targetId: TARGET, moderatorId: MOD, reason: 'fin', source: 'panel' });
  const to = await core.execute(client, { type: 'timeout', targetId: TARGET, moderatorId: MOD, reason: 'calme', durationMs: 600e3, source: 'panel' });
  assert.ok(to.ok, to.error); assert.ok(calls.some((c) => c[0] === 'timeout'));
});

test('levée d’un warn : annulée dans l’historique, jamais supprimée', async () => {
  const w = await core.execute(client, { type: 'warn', targetId: TARGET, moderatorId: MOD, reason: 'test levée', source: 'panel' });
  const before = count();
  const out = await core.revokeSanction(client, { code: w.code, moderatorId: MOD, reason: 'erreur', source: 'panel' });
  assert.ok(out.ok); assert.equal(count(), before);
  assert.equal(statusOf(db.prepare('SELECT * FROM sanctions WHERE code=?').get(w.code)), 'revoked');
  assert.equal((await core.revokeSanction(client, { code: w.code, moderatorId: MOD })).ok, false); // déjà levée
});

test('SQL du panel : filtre par statut / type / staff, pagination', () => {
  const q = db.prepare(`SELECT * FROM (SELECT s.*, ${STATUS_SQL} AS status FROM sanctions s) WHERE status=? AND type=? AND (moderator_id=?) ORDER BY created_at DESC LIMIT ? OFFSET ?`);
  assert.ok(q.all(Date.now(), 'revoked', 'ban', MOD, 25, 0).length >= 1);
  assert.equal(q.all(Date.now(), 'active', 'ban', MOD, 25, 0).length, 0);
});

test('catalogue : injection au démarrage, idempotente', () => {
  const appSeed = require('../src/web/services/appseed'); const catalog = require('../src/app/seed-catalog');
  appSeed(); appSeed();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM app_optimizations').get().n, catalog.length);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM app_games').get().n >= 10);
});

test('absences : insertion et états', () => {
  db.prepare('INSERT INTO absences(user_id,username,start_date,end_date,created_at) VALUES(?,?,?,?,?)').run(MOD, 'Mod', '2026-12-01', '2026-12-05', Date.now());
  const { absenceState } = require('../src/absence-status');
  assert.equal(absenceState(db.prepare('SELECT * FROM absences').get(), '2026-12-03'), 'absent');
});

test('nettoyage', () => { fs.rmSync(tmp, { recursive: true, force: true }); });

test('permsOfMember : rôles staff configurés sur le site (union, owner, non-staff)', () => {
  const { permsOfMember, hasPerm, invalidateStaffRoles, staffRoleIds, ticketRoleIds } = require('../src/permissions');
  const mk = (id, roleIds) => ({ id, roles: { cache: { has: (r) => roleIds.includes(r) } } });
  const R_MODO = '500000000000000001', R_SUP = '500000000000000002';
  db.prepare("INSERT INTO staff_roles(role_id,title,level,perms) VALUES(?,?,?,?)").run(R_MODO, 'Modérateur', 20, 'sanctions.view,sanctions.kick,messages.clear');
  db.prepare("INSERT INTO staff_roles(role_id,title,level,perms) VALUES(?,?,?,?)").run(R_SUP, 'Support', 5, 'sanctions.view,tickets.manage');
  invalidateStaffRoles();
  const both = permsOfMember(mk('1', [R_MODO, R_SUP]));
  assert.deepEqual([...both].sort(), ['messages.clear', 'sanctions.kick', 'sanctions.view', 'tickets.manage']);
  assert.equal(hasPerm(mk('2', [R_SUP]), 'sanctions.kick'), false);
  assert.equal(permsOfMember(mk('3', ['999'])).size, 0);                       // pas staff : aucune permission
  assert.ok(permsOfMember(mk('4', ['1576731519924314284'])).size >= 20);       // OWNER : tout
  assert.ok(staffRoleIds().includes(R_MODO) && staffRoleIds().includes(R_SUP));
  assert.ok(ticketRoleIds().includes(R_SUP) && !ticketRoleIds().includes(R_MODO)); // seuls les rôles « tickets.manage » voient les tickets
  db.prepare('UPDATE staff_roles SET perms=? WHERE role_id=?').run('', R_SUP); invalidateStaffRoles();
  assert.equal(permsOfMember(mk('2', [R_SUP])).size, 0);                       // retirer les permissions sur le site prend effet
});
