/**
 * Panel staff Discord — relié au bot. Chaque route re-vérifie rôles ET permissions côté serveur (auth.requirePanel + needPerm).
 * Les sanctions sont réellement exécutées par le bot (moderation-core), jamais simulées.
 */
const express = require('express');
const db = require('../../db');
const config = require('../../config');
const { log, getClient } = require('../../logger');
const core = require('../../moderation-core');
const settings = require('../../settings');
const { parseDuration, formatDuration } = require('../../utils');
const { TYPES, TYPE_LABEL, STATUS_LABEL, STATUS_SQL, statusOf } = require('../../sanction-status');
const { absenceState, effectiveEnd, validateAbsenceInput, monthGrid, todayParis, STATE_LABEL } = require('../../absence-status');
const { PERMS, PERM_GROUPS, ALL, SANCTION_PERM, ROLE_TEMPLATES, TITLE_PRESETS } = require('../../staffperms');
const { staffRoleIds, ownerRoleIds, invalidateStaffRoles } = require('../../permissions');
const { purge, protectedChannelIds } = require('../../bot/commands/messages');
const { ChannelType } = require('discord.js');
const { notify, fr } = require('../../bot/absences');

module.exports = (auth) => {
  const r = express.Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  r.use(auth.requirePanel);
  const need = auth.needPerm;
  const guild = () => getClient()?.guilds.cache.get(config.discord.guildId);
  const view = (res, name, data) => res.render(`staff/${name}`, { PERMS, PERM_GROUPS, ROLE_TEMPLATES, TITLE_PRESETS, STATUS_LABEL, TYPE_LABEL, STATE_LABEL, TYPES, ...data });
  const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => '\\' + c)}%`;

  /* ---------------- Membres du staff (rôles Discord), mis en cache 2 min ---------------- */
  let staffCache = { exp: 0, list: [] };
  async function staffMembers() {
    if (staffCache.exp > Date.now()) return staffCache.list;
    const g = guild(); if (!g) return [];
    await g.members.fetch().catch(() => {});
    const ids = staffRoleIds();
    const list = g.members.cache.filter((m) => !m.user.bot && ids.some((id) => m.roles.cache.has(id)))
      .map((m) => ({ id: m.id, tag: m.user.tag, name: m.displayName })).sort((a, b) => a.name.localeCompare(b.name));
    staffCache = { exp: Date.now() + 120_000, list }; return list;
  }

  /* ---------------- Filtres de l'historique ---------------- */
  function sanctionQuery(q) {
    const where = [], params = [Date.now()];
    if (q.q) { const l = like(q.q); where.push("(user_id LIKE ? ESCAPE '\\' OR username LIKE ? ESCAPE '\\' OR reason LIKE ? ESCAPE '\\' OR code LIKE ? ESCAPE '\\')"); params.push(l, l, l, l); }
    if (TYPES.includes(q.type)) { where.push('type=?'); params.push(q.type); }
    if (['active', 'expired', 'revoked', 'applied'].includes(q.status)) { where.push('status=?'); params.push(q.status); }
    if (q.staff) { where.push("(moderator_id=? OR moderator_name LIKE ? ESCAPE '\\')"); params.push(q.staff, like(q.staff)); }
    if (q.member) { where.push('user_id=?'); params.push(q.member); }
    const from = Date.parse(q.from || ''), to = Date.parse(q.to || '');
    if (!isNaN(from)) { where.push('created_at>=?'); params.push(from); }
    if (!isNaN(to)) { where.push('created_at<?'); params.push(to + 864e5); }
    const col = { date: 'created_at', type: 'type', user: 'username', staff: 'moderator_name', status: 'status' }[q.sort] || 'created_at';
    const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
    return { sql: `FROM (SELECT s.*, ${STATUS_SQL} AS status FROM sanctions s) ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params, order: `ORDER BY ${col} ${dir}, id DESC` };
  }

  /* ---------------- Dashboard & statistiques (données réellement enregistrées) ---------------- */
  r.get('/', (req, res) => {
    const d = { today: todayParis() };
    if (req.panel.can('stats.view')) {
      const now = Date.now(), d30 = now - 30 * 864e5;
      d.total = db.prepare('SELECT COUNT(*) n FROM sanctions').get().n;
      d.byType = db.prepare('SELECT type, COUNT(*) n FROM sanctions GROUP BY type ORDER BY n DESC').all();
      d.byStaff = db.prepare('SELECT moderator_id id, MAX(moderator_name) name, COUNT(*) n FROM sanctions GROUP BY moderator_id ORDER BY n DESC LIMIT 10').all();
      d.last30 = db.prepare('SELECT COUNT(*) n FROM sanctions WHERE created_at>?').get(d30).n;
      const rows = db.prepare("SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch') d, COUNT(*) n FROM sanctions WHERE created_at>? GROUP BY d").all(now - 14 * 864e5);
      const map = Object.fromEntries(rows.map((x) => [x.d, x.n]));
      d.days = Array.from({ length: 14 }, (_, k) => { const dd = new Date(now - (13 - k) * 864e5).toISOString().slice(0, 10); return { d: dd.slice(5), n: map[dd] || 0 }; });
      d.max = Math.max(1, ...d.days.map((x) => x.n));
      d.activeBans = db.prepare("SELECT COUNT(*) n FROM (SELECT s.*, " + STATUS_SQL + " AS status FROM sanctions s) WHERE status='active' AND type IN ('ban','tempban')").get(now).n;
      const abs = db.prepare('SELECT * FROM absences').all();
      const st = abs.map((a) => absenceState(a, d.today));
      d.absNow = st.filter((x) => x === 'absent').length; d.absSoon = st.filter((x) => x === 'planned').length; d.absLate = st.filter((x) => x === 'late').length; d.absTotal = abs.length;
    }
    const mine = db.prepare('SELECT * FROM absences WHERE user_id=? ORDER BY start_date DESC LIMIT 1').get(req.panel.id);
    d.mine = mine ? { ...mine, state: absenceState(mine, d.today) } : null;
    view(res, 'dashboard', { ...d, title: 'Staff Discord' });
  });

  /* ---------------- Historique des sanctions ---------------- */
  r.get('/sanctions', need('sanctions.view'), (req, res) => {
    const q = sanctionQuery(req.query), page = Math.max(1, parseInt(req.query.page, 10) || 1), per = 25;
    const total = db.prepare(`SELECT COUNT(*) n ${q.sql}`).get(...q.params).n;
    const rows = db.prepare(`SELECT * ${q.sql} ${q.order} LIMIT ? OFFSET ?`).all(...q.params, per, (page - 1) * per);
    view(res, 'sanctions', { rows, total, page, pages: Math.max(1, Math.ceil(total / per)), f: req.query, formatDuration, title: 'Historique des sanctions' });
  });

  r.get('/sanctions/export.csv', need('history.export'), wrap(async (req, res) => {
    const q = sanctionQuery(req.query);
    const rows = db.prepare(`SELECT * ${q.sql} ${q.order} LIMIT 5000`).all(...q.params);
    const cell = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }; // anti injection de formules
    const iso = (t) => (t ? new Date(t).toISOString() : '');
    const head = ['code', 'date', 'type', 'statut', 'user_id', 'pseudo', 'staff_id', 'staff', 'motif', 'duree_ms', 'expiration', 'levee_le', 'levee_par', 'source'];
    const csv = [head.join(','), ...rows.map((s) => [s.code, iso(s.created_at), s.type, s.status, s.user_id, s.username, s.moderator_id, s.moderator_name, s.reason, s.duration_ms, iso(s.expires_at), iso(s.revoked_at), s.revoked_by, s.source].map(cell).join(','))].join('\r\n');
    await log('panel', 'Export CSV des sanctions', { actor: req.panel.id, details: `${rows.length} ligne(s)` });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="sanctions-vayron.csv"' }).send('\ufeff' + csv);
  }));

  /* ---------------- Appliquer une sanction depuis le panel ---------------- */
  const allowedTypes = (req) => TYPES.filter((t) => req.panel.can(SANCTION_PERM[t]));
  r.get('/sanctions/new', (req, res) => {
    const types = allowedTypes(req);
    if (!types.length) return res.status(403).render('error', { status: 403, message: 'Vous n’avez aucune permission de sanction.' });
    const requests = db.prepare('SELECT * FROM sanction_requests ORDER BY id DESC LIMIT 10').all();
    view(res, 'sanction-new', { types, f: req.query, requests, title: 'Appliquer une sanction' });
  });

  r.post('/sanctions', wrap(async (req, res) => {
    const b = req.body, type = String(b.type || '');
    const back = (m) => { res.flash('❌ ' + m); return res.redirect('/staff/sanctions/new'); };
    if (!TYPES.includes(type)) return back('Type de sanction invalide.');
    if (!req.panel.can(SANCTION_PERM[type])) return back('Vous n’avez pas la permission pour cette sanction.'); // vérifié côté serveur
    if (b.confirm !== 'yes') return back('Confirmation requise.');
    let durationMs = null;
    if (['tempban', 'timeout'].includes(type)) { durationMs = parseDuration(b.duration); if (!durationMs) return back('Durée invalide (ex : 30m, 12h, 7d, 2w).'); }
    const res2 = await core.execute(getClient(), { type, targetId: String(b.target || '').trim(), moderatorId: req.panel.id, reason: b.reason, durationMs, source: 'panel', purgeDays: parseInt(b.purge, 10) || 0 });
    if (!res2.ok) return back(res2.error);
    res.flash(`✅ ${TYPE_LABEL[type]} exécuté pour ${res2.user.tag} (sanction ${res2.code}).`);
    res.redirect(`/staff/sanctions/${res2.code}`);
  }));

  /* ---------------- Détail, levée, notes ---------------- */
  r.get('/sanctions/:code', need('sanctions.view'), (req, res) => {
    const s = db.prepare('SELECT * FROM sanctions WHERE code=?').get(String(req.params.code).toUpperCase());
    if (!s) return res.status(404).render('error', { status: 404, message: 'Sanction introuvable.' });
    view(res, 'sanction', {
      s, status: statusOf(s), formatDuration, title: `Sanction ${s.code}`,
      events: db.prepare('SELECT * FROM sanction_events WHERE sanction_code=? ORDER BY id').all(s.code),
      requests: db.prepare('SELECT * FROM sanction_requests WHERE sanction_code=? ORDER BY id').all(s.code),
      canRevoke: req.panel.can('sanctions.revoke') && (!['ban', 'tempban', 'timeout'].includes(s.type) || req.panel.can('sanctions.unban')),
    });
  });

  r.post('/sanctions/:code/revoke', need('sanctions.revoke'), wrap(async (req, res) => {
    const s = db.prepare('SELECT * FROM sanctions WHERE code=?').get(String(req.params.code).toUpperCase());
    if (!s) return res.redirect('/staff/sanctions');
    if (['ban', 'tempban', 'timeout'].includes(s.type) && !req.panel.can('sanctions.unban')) { res.flash('❌ Permission UNBAN requise.'); return res.redirect(`/staff/sanctions/${s.code}`); }
    if (req.body.confirm !== 'yes') { res.flash('❌ Confirmation requise.'); return res.redirect(`/staff/sanctions/${s.code}`); }
    const out = await core.revokeSanction(getClient(), { code: s.code, moderatorId: req.panel.id, reason: String(req.body.reason || '').trim() || 'Levée depuis le panel', source: 'panel' });
    res.flash(out.ok ? '✅ Sanction levée (conservée dans l’historique).' : '❌ ' + out.error);
    res.redirect(`/staff/sanctions/${s.code}`);
  }));

  r.post('/sanctions/:code/note', need('history.manage'), wrap(async (req, res) => {
    const s = db.prepare('SELECT code FROM sanctions WHERE code=?').get(String(req.params.code).toUpperCase());
    const text = String(req.body.note || '').trim().slice(0, 500);
    if (s && text) { core.addEvent(s.code, 'note', req.panel.id, text); await log('panel', 'Note ajoutée à une sanction', { actor: req.panel.id, details: `\`${s.code}\` — ${text}` }); }
    res.redirect(`/staff/sanctions/${req.params.code}`);
  }));

  /* ---------------- Membres ---------------- */
  r.get('/api/members', need('members.view', 'members.roles', 'sanctions.warn', 'sanctions.kick', 'sanctions.ban', 'sanctions.tempban', 'sanctions.timeout', 'sanctions.unban'), wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 40);
    if (q.length < 2) return res.json([]);
    const g = guild(); if (!g) return res.json([]);
    const found = await g.members.search({ query: q, limit: 8 }).catch(() => null);
    res.json([...(found?.values() || [])].map((m) => ({ id: m.id, tag: m.user.tag, name: m.displayName })));
  }));

  r.get('/members', need('members.view'), wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 40); let results = [];
    if (q.length >= 2 && guild()) results = [...((await guild().members.search({ query: q, limit: 20 }).catch(() => null))?.values() || [])].map((m) => ({ id: m.id, tag: m.user.tag, name: m.displayName }));
    if (/^\d{15,22}$/.test(q) && !results.length) results = [{ id: q, tag: 'ID Discord', name: q }];
    view(res, 'members', { q, results, title: 'Membres' });
  }));

  r.get('/members/:id', need('members.view'), wrap(async (req, res) => {
    const id = req.params.id; if (!/^\d{15,22}$/.test(id)) return res.status(404).render('error', { status: 404, message: 'ID invalide.' });
    const g = guild(), user = await getClient().users.fetch(id).catch(() => null);
    if (!user) return res.status(404).render('error', { status: 404, message: 'Utilisateur Discord introuvable.' });
    const m = await g.members.fetch(id).catch(() => null);
    const banned = !!(await g.bans.fetch({ user: id, force: true }).catch(() => null));
    const rows = db.prepare(`SELECT * FROM (SELECT s.*, ${STATUS_SQL} AS status FROM sanctions s) WHERE user_id=? ORDER BY created_at DESC`).all(Date.now(), id);
    view(res, 'member', { user, m, banned, rows, timedOut: m?.communicationDisabledUntilTimestamp > Date.now(), formatDuration, title: user.tag });
  }));

  /* ---------------- Absences ---------------- */
  const decorate = (a, req) => ({ ...a, state: absenceState(a), showReason: a.user_id === req.panel.id || req.panel.can('absences.reasons') });

  r.get('/absences', wrap(async (req, res) => {
    const all = req.panel.can('absences.view');
    const f = { state: String(req.query.state || ''), staff: String(req.query.staff || '') };
    let rows = (all ? db.prepare('SELECT * FROM absences ORDER BY start_date DESC LIMIT 500').all() : db.prepare('SELECT * FROM absences WHERE user_id=? ORDER BY start_date DESC').all(req.panel.id)).map((a) => decorate(a, req));
    if (f.state) rows = rows.filter((a) => a.state === f.state);
    if (f.staff && all) rows = rows.filter((a) => a.user_id === f.staff);
    let team = [];
    if (all) { const members = await staffMembers(); const cur = new Set(db.prepare('SELECT * FROM absences').all().filter((a) => absenceState(a) === 'absent' || absenceState(a) === 'late').map((a) => a.user_id)); team = members.map((m) => ({ ...m, absent: cur.has(m.id) })); }
    view(res, 'absences', { rows, f, team, all, today: todayParis(), title: 'Absences' });
  }));

  r.get('/absences/calendar', need('absences.view'), (req, res) => {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.m) ? req.query.m : todayParis().slice(0, 7);
    const weeks = monthGrid(month), first = weeks[0][0].date, last = weeks[weeks.length - 1][6].date;
    const items = db.prepare('SELECT * FROM absences WHERE start_date<=? AND end_date>=?').all(last, first)
      .map((a) => ({ ...a, end: effectiveEnd(a) })).filter((a) => a.end >= a.start_date);
    const [y, m] = month.split('-').map(Number), shift = (d) => { const x = new Date(Date.UTC(y, m - 1 + d, 1)); return x.toISOString().slice(0, 7); };
    view(res, 'calendar', { month, weeks, items, prev: shift(-1), next: shift(1), today: todayParis(), title: 'Calendrier des absences' });
  });

  r.post('/absences', wrap(async (req, res) => {
    const b = req.body, errs = validateAbsenceInput(b);
    if (errs.length) { res.flash('❌ ' + errs.join(' ')); return res.redirect('/staff/absences'); }
    const info = db.prepare('INSERT INTO absences(user_id,username,start_date,end_date,reason,comment,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(req.panel.id, req.panel.name, b.start_date, b.end_date, String(b.reason || '').trim() || null, String(b.comment || '').trim() || null, Date.now());
    db.prepare('INSERT INTO absence_events(absence_id,action,actor_id,details,created_at) VALUES(?,?,?,?,?)').run(info.lastInsertRowid, 'created', req.panel.id, `${b.start_date} → ${b.end_date}`, Date.now());
    await log('panel', 'Absence déclarée', { actor: req.panel.id, details: `${b.start_date} → ${b.end_date}` });
    if (settings.bool('absence.notify_declare')) await notify(getClient(), `📝 **${req.panel.name}** a déclaré une absence du ${fr(b.start_date)} au ${fr(b.end_date)}.`);
    res.flash('✅ Absence déclarée.'); res.redirect('/staff/absences');
  }));

  const loadAbsence = (req, res) => {
    const a = db.prepare('SELECT * FROM absences WHERE id=?').get(req.params.id);
    if (!a) { res.status(404).render('error', { status: 404, message: 'Absence introuvable.' }); return null; }
    const mine = a.user_id === req.panel.id;
    if (!mine && !req.panel.can('absences.manage') && !req.panel.can('absences.view')) { res.status(403).render('error', { status: 403, message: 'Accès refusé.' }); return null; }
    return { a, mine, canEdit: mine || req.panel.can('absences.manage') };
  };

  r.get('/absences/:id', (req, res) => {
    const x = loadAbsence(req, res); if (!x) return;
    view(res, 'absence', { a: decorate(x.a, req), canEdit: x.canEdit, mine: x.mine, events: db.prepare('SELECT * FROM absence_events WHERE absence_id=? ORDER BY id').all(x.a.id), title: 'Absence' });
  });

  r.post('/absences/:id/edit', wrap(async (req, res) => {
    const x = loadAbsence(req, res); if (!x) return;
    if (!x.canEdit || x.a.ended_at) { res.flash('❌ Modification impossible.'); return res.redirect(`/staff/absences/${x.a.id}`); }
    const b = req.body, errs = validateAbsenceInput({ ...b, start_date: b.start_date, end_date: b.end_date }, '0000-00-00');
    if (errs.length) { res.flash('❌ ' + errs.join(' ')); return res.redirect(`/staff/absences/${x.a.id}`); }
    db.prepare('UPDATE absences SET start_date=?,end_date=?,reason=?,comment=?,updated_at=?,notified_start=0,notified_return=0 WHERE id=?')
      .run(b.start_date, b.end_date, String(b.reason || '').trim() || null, String(b.comment || '').trim() || null, Date.now(), x.a.id);
    db.prepare('INSERT INTO absence_events(absence_id,action,actor_id,details,created_at) VALUES(?,?,?,?,?)').run(x.a.id, x.mine ? 'edited' : 'admin_edit', req.panel.id, `${x.a.start_date}→${x.a.end_date} devient ${b.start_date}→${b.end_date}`, Date.now());
    if (!x.mine) await log('panel', 'Absence modifiée par un responsable', { actor: req.panel.id, details: `Absence #${x.a.id} de <@${x.a.user_id}>` });
    res.flash('✅ Absence mise à jour.'); res.redirect(`/staff/absences/${x.a.id}`);
  }));

  r.post('/absences/:id/end', wrap(async (req, res) => {
    const x = loadAbsence(req, res); if (!x) return;
    if (!x.canEdit || x.a.ended_at) { res.flash('❌ Action impossible.'); return res.redirect(`/staff/absences/${x.a.id}`); }
    db.prepare('UPDATE absences SET ended_at=?, ended_by=?, updated_at=? WHERE id=?').run(Date.now(), req.panel.id, Date.now(), x.a.id);
    db.prepare('INSERT INTO absence_events(absence_id,action,actor_id,details,created_at) VALUES(?,?,?,?,?)').run(x.a.id, x.mine ? 'ended' : 'admin_closed', req.panel.id, 'Absence terminée', Date.now());
    if (!x.mine) await log('panel', 'Absence clôturée par un responsable', { actor: req.panel.id, details: `Absence #${x.a.id} de <@${x.a.user_id}>` });
    res.flash('✅ Absence terminée.'); res.redirect('/staff/absences');
  }));

  /* ---------------- Rôles du staff : configurés sur le site par OWNER / CO-OWNER ---------------- */
  const guildRoles = () => { const g = guild(); return g ? [...g.roles.cache.values()].filter((x) => x.id !== g.id).sort((a, b) => b.position - a.position) : []; };

  r.get('/roles', auth.ownerOnly, (req, res) => {
    const g = guild();
    const rows = db.prepare('SELECT * FROM staff_roles ORDER BY level DESC, title').all().map((c) => {
      const role = g?.roles.cache.get(c.role_id) || null;
      return { ...c, role, perms: new Set(c.perms.split(',').filter(Boolean)), count: role ? role.members.size : 0 };
    });
    view(res, 'roles', { rows, roles: guildRoles(), ownerRoles: ownerRoleIds(), title: 'Rôles du staff' });
  });

  r.post('/roles', auth.ownerOnly, wrap(async (req, res) => {
    const b = req.body, id = String(b.role_id || '').trim(), g = guild(), role = g?.roles.cache.get(id);
    const fail = (m) => { res.flash('❌ ' + m); return res.redirect('/staff/roles'); };
    if (!/^\d{15,22}$/.test(id)) return fail('ID de rôle invalide.');
    if (!role || id === g.id) return fail('Rôle introuvable sur le serveur.');
    if (ownerRoleIds().includes(id)) return fail('Les rôles OWNER / CO-OWNER ont déjà tous les droits.');
    const title = String(b.title || '').trim().slice(0, 40);
    if (!title) return fail('Un titre est requis (ex : Modérateur, Support, Fondateur…).');
    const level = Math.min(100, Math.max(0, parseInt(b.level, 10) || 0));
    let perms = ALL.filter((p) => [].concat(b.perm || []).includes(p));
    if (ROLE_TEMPLATES[b.template]) perms = [...new Set([...perms, ...ROLE_TEMPLATES[b.template].perms])];
    const now = Date.now(), had = db.prepare('SELECT 1 FROM staff_roles WHERE role_id=?').get(id);
    db.prepare(`INSERT INTO staff_roles(role_id,title,level,perms,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(role_id) DO UPDATE SET title=excluded.title, level=excluded.level, perms=excluded.perms, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .run(id, title, level, perms.join(','), req.panel.id, now, req.panel.id, now);
    invalidateStaffRoles(); staffCache.exp = 0;
    await log('panel', had ? 'Rôle staff modifié' : 'Rôle staff ajouté', { actor: req.panel.id, details: `<@&${id}> (${role.name}) — ${title} — ${perms.length} permission(s)` });
    res.flash(`✅ Rôle « ${role.name} » enregistré (${title}, ${perms.length} permissions).`); res.redirect('/staff/roles');
  }));

  r.post('/roles/:id/delete', auth.ownerOnly, wrap(async (req, res) => {
    if (/^\d{15,22}$/.test(req.params.id)) {
      db.prepare('DELETE FROM staff_roles WHERE role_id=?').run(req.params.id);
      invalidateStaffRoles(); staffCache.exp = 0;
      await log('panel', 'Rôle staff retiré de la configuration', { actor: req.panel.id, details: `<@&${req.params.id}> (le rôle Discord n’est pas supprimé)` });
      res.flash('🗑️ Rôle retiré du staff (le rôle Discord existe toujours).');
    }
    res.redirect('/staff/roles');
  }));

  /* ---------------- Ajouter / retirer un rôle à un membre (ID du membre + ID du rôle) ---------------- */
  function roleProblem(g, mod, role, isOwner) {
    if (!role || role.id === g.id) return 'Rôle introuvable sur le serveur.';
    if (role.managed) return 'Ce rôle est géré par une intégration (non attribuable).';
    if (role.position >= g.members.me.roles.highest.position) return 'Le rôle du bot est inférieur ou égal à ce rôle : déplacez-le plus haut.';
    if (!isOwner) {
      if (g.ownerId !== mod.id && role.position >= mod.roles.highest.position) return 'Ce rôle est supérieur ou égal à votre rôle le plus élevé.';
      if (role.permissions.has('Administrator')) return 'Seuls OWNER / CO-OWNER peuvent gérer un rôle administrateur.';
      if (ownerRoleIds().includes(role.id) || db.prepare('SELECT 1 FROM staff_roles WHERE role_id=?').get(role.id)) return 'Les rôles du staff ne peuvent être attribués que par OWNER / CO-OWNER.';
    }
    return null;
  }

  r.get('/roles/assign', need('members.roles'), wrap(async (req, res) => {
    const g = guild(), mod = await g.members.fetch(req.panel.id).catch(() => null);
    const roles = guildRoles().filter((x) => mod && !roleProblem(g, mod, x, req.panel.isOwner));
    view(res, 'assign-role', { roles, f: req.query, changes: db.prepare('SELECT * FROM role_changes ORDER BY id DESC LIMIT 20').all(), title: 'Attribuer un rôle' });
  }));

  r.post('/roles/assign', need('members.roles'), wrap(async (req, res) => {
    const b = req.body, g = guild(), op = b.op === 'remove' ? 'remove' : 'add', mid = String(b.member || '').trim(), rid = String(b.role || '').trim();
    const reason = String(b.reason || '').trim().slice(0, 200);
    const log2 = (role, status, error) => db.prepare('INSERT INTO role_changes(actor_id,target_id,role_id,role_name,action,reason,status,error,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(req.panel.id, mid, rid, role?.name || null, op, reason, status, error || null, Date.now());
    const fail = (role, m) => { if (/^\d{15,22}$/.test(mid) && /^\d{15,22}$/.test(rid)) log2(role, 'failed', m); res.flash('❌ ' + m); return res.redirect('/staff/roles/assign'); };
    if (!/^\d{15,22}$/.test(mid) || !/^\d{15,22}$/.test(rid)) return fail(null, 'ID du membre ou du rôle invalide.');
    if (b.confirm !== 'yes') return fail(null, 'Confirmation requise.');
    const [mod, target] = await Promise.all([g.members.fetch(req.panel.id).catch(() => null), g.members.fetch(mid).catch(() => null)]);
    const role = g.roles.cache.get(rid);
    if (!mod) return fail(role, 'Votre compte est introuvable sur le serveur.');
    if (!target) return fail(role, 'Ce membre n’est pas sur le serveur.');
    const problem = roleProblem(g, mod, role, req.panel.isOwner);
    if (problem) return fail(role, problem);
    if (!req.panel.isOwner) { const h = core.hierarchyError(g, mod, target); if (h) return fail(role, h); } // pas d'auto-attribution, pas de membre de rang supérieur
    if (op === 'add' && target.roles.cache.has(rid)) return fail(role, 'Ce membre a déjà ce rôle.');
    if (op === 'remove' && !target.roles.cache.has(rid)) return fail(role, 'Ce membre n’a pas ce rôle.');
    try { op === 'add' ? await target.roles.add(role, `[panel] ${req.panel.name}: ${reason || '—'}`) : await target.roles.remove(role, `[panel] ${req.panel.name}: ${reason || '—'}`); }
    catch (e) { return fail(role, `Discord a refusé l’action : ${e.message}`); }
    log2(role, 'ok');
    await log('panel', op === 'add' ? 'Rôle ajouté à un membre' : 'Rôle retiré à un membre', { actor: req.panel.id, details: `Membre : <@${mid}>\nRôle : <@&${rid}> (${role.name})${reason ? `\nMotif : ${reason}` : ''}` });
    res.flash(`✅ Rôle « ${role.name} » ${op === 'add' ? 'ajouté à' : 'retiré de'} ${target.user.tag}.`); res.redirect('/staff/roles/assign');
  }));

  /* ---------------- Supprimer des messages dans un salon ---------------- */
  const canClear = need('messages.clear', 'messages.clear_member');
  const textChannels = () => { const g = guild(); return g ? [...g.channels.cache.values()].filter((c) => [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(c.type)).sort((a, b) => a.rawPosition - b.rawPosition) : []; };

  r.get('/messages', canClear, wrap(async (req, res) => {
    const mod = await guild().members.fetch(req.panel.id).catch(() => null);
    const channels = textChannels().filter((c) => req.panel.isOwner || (mod && c.permissionsFor(mod)?.has('ViewChannel') && !protectedChannelIds().includes(c.id)));
    view(res, 'messages', { channels, title: 'Supprimer des messages' });
  }));

  r.post('/messages', canClear, wrap(async (req, res) => {
    const b = req.body, g = guild(), ch = g?.channels.cache.get(String(b.channel || ''));
    const count = Math.min(500, Math.max(1, parseInt(b.count, 10) || 0)), memberId = String(b.member || '').trim();
    const fail = (m) => { res.flash('❌ ' + m); return res.redirect('/staff/messages'); };
    if (!ch || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(ch.type)) return fail('Salon invalide.');
    if (b.confirm !== 'yes') return fail('Confirmation requise.');
    if (memberId && !/^\d{15,22}$/.test(memberId)) return fail('ID de membre invalide.');
    if (!req.panel.can(memberId ? 'messages.clear_member' : 'messages.clear')) return fail('Vous n’avez pas la permission pour cette action.'); // vérifié côté serveur
    const mod = await g.members.fetch(req.panel.id).catch(() => null);
    if (!req.panel.isOwner) {
      if (protectedChannelIds().includes(ch.id)) return fail('Ce salon est protégé (logs / tickets).');
      if (!mod || !ch.permissionsFor(mod)?.has('ViewChannel')) return fail('Vous n’avez pas accès à ce salon.');
    }
    if (!ch.permissionsFor(g.members.me)?.has(['ViewChannel', 'ReadMessageHistory', 'ManageMessages'])) return fail('Le bot n’a pas les permissions nécessaires dans ce salon.');
    const n = await purge(ch, count, memberId || null);
    await log('moderation', 'Messages supprimés (panel)', { actor: req.panel.id, details: `${n} message(s) supprimé(s) dans <#${ch.id}>${memberId ? ` — membre <@${memberId}>` : ''}` });
    res.flash(`🧹 ${n} message(s) supprimé(s) dans #${ch.name} (les messages de plus de 14 jours ou épinglés sont ignorés).`); res.redirect('/staff/messages');
  }));

  /* ---------------- Permissions & réglages (OWNER / CO-OWNER) ---------------- */
  r.get('/perms', auth.ownerOnly, wrap(async (req, res) => {
    const members = (await staffMembers()).filter((m) => true);
    const stored = Object.fromEntries(db.prepare('SELECT user_id, perms FROM staff_perms').all().map((p) => [p.user_id, new Set(p.perms.split(','))]));
    view(res, 'perms', { members, stored, title: 'Permissions du staff' });
  }));
  r.post('/perms/:id', auth.ownerOnly, wrap(async (req, res) => {
    const id = req.params.id; if (!/^\d{15,22}$/.test(id)) return res.redirect('/staff/perms');
    const list = ALL.filter((p) => [].concat(req.body.perm || []).includes(p));
    db.prepare('INSERT INTO staff_perms(user_id,perms,updated_by,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET perms=excluded.perms, updated_by=excluded.updated_by, updated_at=excluded.updated_at').run(id, list.join(','), req.panel.id, Date.now());
    await log('panel', 'Permissions staff modifiées', { actor: req.panel.id, details: `<@${id}> : ${list.join(', ') || 'aucune'}` });
    res.flash('✅ Permissions enregistrées.'); res.redirect('/staff/perms');
  }));

  r.get('/settings', auth.ownerOnly, (req, res) => view(res, 'settings', { s: settings, channel: config.staffChannelId, title: 'Réglages staff' }));
  r.post('/settings', auth.ownerOnly, wrap(async (req, res) => {
    for (const k of ['absence.notify_declare', 'absence.notify_start', 'absence.notify_return']) settings.set(k, req.body[k] === 'on' ? '1' : '0');
    await log('panel', 'Réglages des notifications modifiés', { actor: req.panel.id });
    res.flash('✅ Réglages enregistrés.'); res.redirect('/staff/settings');
  }));

  /* ---------------- Logs ---------------- */
  r.get('/logs', need('logs.view'), (req, res) => {
    const cats = ['moderation', 'panel', 'security', 'ticket'], cat = cats.includes(req.query.cat) ? req.query.cat : '';
    const logs = cat ? db.prepare('SELECT * FROM logs WHERE category=? ORDER BY id DESC LIMIT 300').all(cat) : db.prepare("SELECT * FROM logs WHERE category IN ('moderation','panel','security','ticket') ORDER BY id DESC LIMIT 300").all();
    view(res, 'logs', { logs, cats, cat, title: 'Logs staff' });
  });

  return r;
};
