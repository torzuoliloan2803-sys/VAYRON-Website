const test = require('node:test');
const assert = require('node:assert/strict');
const { validateAction, validateActions } = require('../src/app/safety');
const { validateOptimization } = require('../src/app/validate');
const catalog = require('../src/app/seed-catalog');
const sign = require('../src/app/sign');
const { statusOf } = require('../src/sanction-status');
const { absenceState, validateAbsenceInput, monthGrid, todayParis } = require('../src/absence-status');
const { resolvePerms, ALL } = require('../src/staffperms');

test('sécurité : le registre de Windows Defender est refusé', () => {
  assert.ok(validateAction({ type: 'registry', hive: 'HKLM', path: 'SOFTWARE\\Microsoft\\Windows Defender\\Real-Time Protection', name: 'DisableRealtimeMonitoring', valueType: 'REG_DWORD', value: 1 }).length);
  assert.ok(validateAction({ type: 'registry', hive: 'HKLM', path: 'SOFTWARE\\Policies\\Microsoft\\Windows Defender', name: 'DisableAntiSpyware', valueType: 'REG_DWORD', value: 1 }).length);
});
test('sécurité : services critiques refusés, services normaux acceptés', () => {
  for (const s of ['WinDefend', 'mpssvc', 'EventLog', 'wuauserv', 'BFE']) assert.ok(validateAction({ type: 'service', name: s, startup: 'disabled' }).length, s);
  assert.equal(validateAction({ type: 'service', name: 'DiagTrack', startup: 'disabled', stop: true }).length, 0);
});
test('sécurité : types d’actions arbitraires refusés (pas de commande libre)', () => {
  assert.ok(validateAction({ type: 'command', cmd: 'del /s C:\\' }).length);
  assert.ok(validateAction({ type: 'powercfg', op: 'import', file: 'x' }).length);
  assert.ok(validateAction({ type: 'registry', hive: 'HKCR', path: 'x', name: 'y', valueType: 'REG_DWORD', value: 1 }).length);
  assert.ok(validateAction({ type: 'registry', hive: 'HKCU', path: 'x', name: 'y', valueType: 'REG_DWORD', value: -1 }).length);
  assert.ok(validateActions([]).length);
});
test('catalogue initial : toutes les entrées sont valides, uniques et sans doublon d’action', () => {
  assert.ok(catalog.length >= 25);
  const ids = new Set(), sigs = new Set();
  for (const o of catalog) {
    assert.deepEqual(validateOptimization(o), [], o.id);
    assert.ok(!ids.has(o.id), `id en double : ${o.id}`); ids.add(o.id);
    const sig = JSON.stringify(o.actions); assert.ok(!sigs.has(sig), `actions en double : ${o.id}`); sigs.add(sig);
  }
});
test('signature Ed25519 : valide, et toute altération est détectée', () => {
  const { publicPem, privatePem } = sign.genKeypair();
  const env = sign.signed(privatePem, { a: 1, items: ['x'] });
  assert.ok(sign.verify(publicPem, env.payload, env.signature));
  assert.ok(!sign.verify(publicPem, env.payload.replace('"a":1', '"a":2'), env.signature));
  assert.ok(!sign.verify(sign.genKeypair().publicPem, env.payload, env.signature));
});
test('statuts de sanctions', () => {
  const now = 1_000_000;
  assert.equal(statusOf({ type: 'ban' }, now), 'active');
  assert.equal(statusOf({ type: 'ban', revoked_at: 5 }, now), 'revoked');
  assert.equal(statusOf({ type: 'tempban', expires_at: now + 1 }, now), 'active');
  assert.equal(statusOf({ type: 'tempban', expires_at: now - 1 }, now), 'expired');
  assert.equal(statusOf({ type: 'timeout', expires_at: now + 10 }, now), 'active');
  assert.equal(statusOf({ type: 'warn' }, now), 'applied');
});
test('absences : états et validation', () => {
  const a = { start_date: '2026-12-01', end_date: '2026-12-05', ended_at: null };
  assert.equal(absenceState(a, '2026-11-30'), 'planned');
  assert.equal(absenceState(a, '2026-12-03'), 'absent');
  assert.equal(absenceState(a, '2026-12-06'), 'late');
  assert.equal(absenceState({ ...a, ended_at: 1 }, '2026-12-06'), 'ended');
  assert.deepEqual(validateAbsenceInput({ start_date: '2026-12-01', end_date: '2026-12-05' }, '2026-11-30'), []);
  assert.ok(validateAbsenceInput({ start_date: '2026-12-05', end_date: '2026-12-01' }, '2026-11-30').length);
  assert.ok(validateAbsenceInput({ start_date: '2026-01-01', end_date: '2026-01-05' }, '2026-11-30').length);
  assert.match(todayParis(), /^\d{4}-\d{2}-\d{2}$/);
});
test('calendrier : semaines complètes lundi→dimanche', () => {
  const g = monthGrid('2026-12');
  assert.ok(g.every((w) => w.length === 7));
  assert.equal(g[0][1].date, '2026-12-01'); // 1er décembre 2026 = mardi
  assert.equal(g.flat().filter((c) => c.inMonth).length, 31);
});
test('permissions staff : owner = tout, staff = ce qui est accordé, autre = rien', () => {
  assert.equal(resolvePerms({ isOwner: true }).size, ALL.length);
  const p = resolvePerms({ isStaffRole: true, stored: 'sanctions.view,sanctions.warn,inconnu' });
  assert.deepEqual([...p].sort(), ['sanctions.view', 'sanctions.warn']);
  assert.equal(resolvePerms({ stored: 'sanctions.ban' }).size, 0);
});

const { evalLicense, buildLicensePayload } = require('../src/app/license-eval');
const semver = require('../src/app/semver');
test('licence : états actif / HWID / expiration / révocation / suspension', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const base = { status: 'active', hwid: 'HW-12345678', type: 'month', activated_at: '2026-12-01T00:00:00Z', expires_at: '2026-12-31T00:00:00Z' };
  assert.equal(evalLicense(base, 'HW-12345678', { now }).ok, true);
  assert.equal(evalLicense(base, 'AUTRE-PC-0000', { now }).error, 'hwid_mismatch');
  assert.equal(evalLicense({ ...base, expires_at: '2026-12-05T00:00:00Z' }, 'HW-12345678', { now }).error, 'expired');
  assert.equal(evalLicense({ ...base, status: 'revoked' }, 'HW-12345678', { now }).error, 'revoked');
  assert.equal(evalLicense({ ...base, status: 'suspended' }, 'HW-12345678', { now }).error, 'suspended');
  assert.equal(evalLicense({ ...base, type: 'lifetime', expires_at: null }, 'HW-12345678', { now }).ok, true);
  assert.equal(evalLicense({ ...base, type: 'one_time', expires_at: null, activated_at: '2026-12-09T20:00:00Z' }, 'HW-12345678', { now }).ok, true);
  assert.equal(evalLicense({ ...base, type: 'one_time', expires_at: null, activated_at: '2026-12-01T00:00:00Z' }, 'HW-12345678', { now }).error, 'expired');
  assert.equal(evalLicense(null, 'x').error, 'invalid_key');
});
test('jeton de licence : la grâce ne dépasse jamais la fin de licence', () => {
  const now = 1_000_000_000_000, until = now + 3 * 864e5;
  const p = buildLicensePayload({ lic: { type: 'week' }, uid: '1', hwid: 'h', until, now });
  assert.equal(p.grace_until, until); assert.equal(p.valid_until, now + 24 * 3600e3);
  assert.equal(buildLicensePayload({ lic: { type: 'lifetime' }, uid: '1', hwid: 'h', until: null, now }).grace_until, now + 7 * 864e5);
});
test('semver', () => {
  assert.equal(semver.cmp('1.10.0', '1.9.9'), 1); assert.equal(semver.cmp('1.0.0', '1.0.0'), 0); assert.equal(semver.cmp('0.9.0', '1.0.0'), -1);
  assert.ok(semver.valid('1.2.3') && !semver.valid('1.2') && !semver.valid('a.b.c'));
});

const { PERM_GROUPS, ROLE_TEMPLATES } = require('../src/staffperms');
test('permissions : au moins 20, sans doublon, modèles cohérents', () => {
  assert.ok(ALL.length >= 20, `seulement ${ALL.length}`);
  assert.equal(new Set(ALL).size, ALL.length);
  assert.equal(PERM_GROUPS.flatMap((g) => Object.keys(g.perms)).length, ALL.length);
  for (const t of Object.values(ROLE_TEMPLATES)) assert.ok(t.perms.every((p) => ALL.includes(p)));
  assert.equal(ROLE_TEMPLATES.founder.perms.length, ALL.length);
  assert.ok(ROLE_TEMPLATES.support.perms.length < ROLE_TEMPLATES.moderator.perms.length && ROLE_TEMPLATES.moderator.perms.length < ROLE_TEMPLATES.admin.perms.length);
});
test('permissions : union des rôles, un non-staff n’a rien, owner a tout', () => {
  const p = resolvePerms({ isStaffRole: true, rolePerms: ['sanctions.view,sanctions.warn', 'messages.clear,bidon'], stored: 'logs.view' });
  assert.deepEqual([...p].sort(), ['logs.view', 'messages.clear', 'sanctions.view', 'sanctions.warn']);
  assert.equal(resolvePerms({ isStaffRole: false, rolePerms: ['sanctions.ban'] }).size, 0);
  assert.equal(resolvePerms({ isOwner: true }).size, ALL.length);
});
