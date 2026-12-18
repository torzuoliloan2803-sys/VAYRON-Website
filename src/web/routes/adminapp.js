/** Administration de VAYRON OPTIMIZER (OWNER / CO-OWNER uniquement — monté derrière auth.requireStaff). */
const express = require('express');
const db = require('../../db');
const { log } = require('../../logger');
const settings = require('../../settings');
const licenses = require('../../licenses');
const semver = require('../../app/semver');
const sign = require('../../app/sign');
const { validateOptimization, CATEGORIES } = require('../../app/validate');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const actor = (req) => req.session.user_id;
const page = (res, name, data) => res.render(`admin/app-${name}`, { active: 'app', ...data });
const back = (res, to, msg) => { if (msg) res.flash(msg); res.redirect(to); };

r.get('/', (req, res) => {
  const n = (t, w = '') => db.prepare(`SELECT COUNT(*) n FROM ${t} ${w}`).get().n;
  page(res, 'hub', { title: 'Application', c: { opt: n('app_optimizations'), games: n('app_games'), cfg: n('app_gameconfigs'), rel: n('app_releases'), act: n('app_activations'), tokens: n('app_tokens', 'WHERE expires_at>' + Date.now()), logs: n('app_logs') },
    errors: db.prepare("SELECT * FROM app_logs WHERE level='error' ORDER BY id DESC LIMIT 15").all(), licensesOn: licenses.enabled() });
});

/* ---------------- Catalogue ---------------- */
r.get('/optimizations', (req, res) => {
  const cat = CATEGORIES.includes(req.query.cat) ? req.query.cat : '', q = String(req.query.q || '').toLowerCase().slice(0, 60);
  let rows = db.prepare('SELECT * FROM app_optimizations ORDER BY id').all().map((x) => ({ ...x, o: JSON.parse(x.data) }));
  if (cat) rows = rows.filter((x) => x.o.category === cat);
  if (q) rows = rows.filter((x) => (x.id + x.o.name).toLowerCase().includes(q));
  page(res, 'optimizations', { rows, cat, q, CATEGORIES, title: 'Catalogue d’optimisations' });
});
const TEMPLATE = { id: 'categorie.nom-de-l-optimisation', name: '', description: '', category: 'Gaming', goal: '', level: 'advanced', risk: 'low', evidence: 'community', windows: ['10', '11'], hardware: 'any', impact: 'Non mesuré', reboot: false,
  actions: [{ type: 'registry', hive: 'HKCU', path: 'Software\\...', name: '', valueType: 'REG_DWORD', value: 0 }] };
r.get('/optimizations/new', (req, res) => page(res, 'optimization-form', { json: JSON.stringify(TEMPLATE, null, 2), isNew: true, errs: [], title: 'Nouvelle optimisation' }));
r.get('/optimizations/:id/edit', (req, res) => {
  const row = db.prepare('SELECT * FROM app_optimizations WHERE id=?').get(req.params.id);
  if (!row) return back(res, '/admin/app/optimizations', '❌ Introuvable.');
  page(res, 'optimization-form', { json: JSON.stringify(JSON.parse(row.data), null, 2), isNew: false, errs: [], title: 'Modifier ' + row.id });
});
r.post('/optimizations', wrap(async (req, res) => {
  let o, errs = [];
  try { o = JSON.parse(String(req.body.json || '')); } catch (e) { errs = ['JSON invalide : ' + e.message]; }
  if (o) errs = validateOptimization(o);
  const isNew = req.body.isNew === '1', exists = o && db.prepare('SELECT 1 FROM app_optimizations WHERE id=?').get(o.id);
  if (!errs.length && isNew && exists) errs.push('Cet id existe déjà.');
  if (!errs.length && !isNew && req.body.id !== o.id) errs.push('L’id ne peut pas être modifié.');
  if (errs.length) return res.status(400).render('admin/app-optimization-form', { active: 'app', json: String(req.body.json || ''), isNew, errs, title: 'Optimisation', });
  db.prepare('INSERT INTO app_optimizations(id,data,enabled,updated_at) VALUES(?,?,1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at').run(o.id, JSON.stringify(o), Date.now());
  await log('panel', isNew ? 'Optimisation créée' : 'Optimisation modifiée', { actor: actor(req), details: `${o.id} — ${o.name}` });
  back(res, '/admin/app/optimizations', '✅ Optimisation enregistrée.');
}));
r.post('/optimizations/:id/toggle', wrap(async (req, res) => {
  const x = db.prepare('SELECT * FROM app_optimizations WHERE id=?').get(req.params.id);
  if (x) { db.prepare('UPDATE app_optimizations SET enabled=?, updated_at=? WHERE id=?').run(x.enabled ? 0 : 1, Date.now(), x.id); await log('panel', x.enabled ? 'Optimisation désactivée' : 'Optimisation activée', { actor: actor(req), details: x.id }); }
  res.redirect('/admin/app/optimizations');
}));
r.post('/optimizations/:id/delete', wrap(async (req, res) => {
  db.prepare('DELETE FROM app_optimizations WHERE id=?').run(req.params.id);
  await log('panel', 'Optimisation supprimée', { actor: actor(req), details: req.params.id });
  back(res, '/admin/app/optimizations', '🗑️ Supprimée.');
}));

/* ---------------- Jeux ---------------- */
r.get('/games', (req, res) => page(res, 'games', { rows: db.prepare('SELECT * FROM app_games ORDER BY name').all(), edit: db.prepare('SELECT * FROM app_games WHERE slug=?').get(String(req.query.edit || '')), title: 'Jeux & profils' }));
r.post('/games', wrap(async (req, res) => {
  const b = req.body, slug = String(b.slug || '').trim().toLowerCase();
  const ids = String(b.optimization_ids || '').split(',').map((s) => s.trim()).filter(Boolean);
  const procs = String(b.processes || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!/^[a-z0-9-]{2,40}$/.test(slug) || !String(b.name || '').trim() || procs.some((p) => !/^[\w .()-]{1,80}\.exe$/i.test(p))) return back(res, '/admin/app/games', '❌ Slug, nom ou processus (.exe) invalide.');
  const unknown = ids.filter((i) => !db.prepare('SELECT 1 FROM app_optimizations WHERE id=?').get(i));
  if (unknown.length) return back(res, '/admin/app/games', '❌ Optimisations inconnues : ' + unknown.join(', '));
  db.prepare(`INSERT INTO app_games(slug,name,processes,optimization_ids,notes,enabled,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(slug) DO UPDATE SET name=excluded.name, processes=excluded.processes, optimization_ids=excluded.optimization_ids, notes=excluded.notes, enabled=excluded.enabled, updated_at=excluded.updated_at`)
    .run(slug, String(b.name).trim().slice(0, 80), procs.join(','), ids.join(','), String(b.notes || '').slice(0, 500), b.enabled === 'on' ? 1 : 0, Date.now());
  await log('panel', 'Profil de jeu enregistré', { actor: actor(req), details: slug });
  back(res, '/admin/app/games', '✅ Profil enregistré.');
}));
r.post('/games/:slug/delete', wrap(async (req, res) => { db.prepare('DELETE FROM app_games WHERE slug=?').run(req.params.slug); await log('panel', 'Profil de jeu supprimé', { actor: actor(req), details: req.params.slug }); res.redirect('/admin/app/games'); }));

/* ---------------- GameConfig Fortnite (versions immuables, activation = distribution) ---------------- */
r.get('/gameconfig', (req, res) => page(res, 'gameconfig', { rows: db.prepare("SELECT id,game,version,sha256,notes,active,created_at,created_by,length(content) size FROM app_gameconfigs WHERE game='fortnite' ORDER BY version DESC").all(), title: 'GameConfig Fortnite' }));
r.get('/gameconfig/:id/raw', (req, res) => { const g = db.prepare('SELECT * FROM app_gameconfigs WHERE id=?').get(req.params.id); if (!g) return res.sendStatus(404); res.type('text/plain').set('Content-Disposition', `attachment; filename="fortnite-gameconfig-v${g.version}.ini"`).send(g.content); });
r.post('/gameconfig', wrap(async (req, res) => {
  const content = String(req.body.content || '').replace(/\r\n/g, '\n');
  if (content.length < 5 || content.length > 190_000) return back(res, '/admin/app/gameconfig', '❌ Contenu vide ou trop volumineux (190 Ko max).');
  const v = (db.prepare("SELECT MAX(version) m FROM app_gameconfigs WHERE game='fortnite'").get().m || 0) + 1;
  db.prepare('INSERT INTO app_gameconfigs(game,version,content,sha256,notes,active,created_by,created_at) VALUES(?,?,?,?,?,0,?,?)').run('fortnite', v, content, sign.sha256(Buffer.from(content)), String(req.body.notes || '').slice(0, 300), actor(req), Date.now());
  await log('panel', 'GameConfig Fortnite : nouvelle version', { actor: actor(req), details: `v${v}` });
  back(res, '/admin/app/gameconfig', `✅ Version ${v} enregistrée (non active). Activez-la pour la distribuer.`);
}));
r.post('/gameconfig/:id/activate', wrap(async (req, res) => {
  const g = db.prepare('SELECT * FROM app_gameconfigs WHERE id=?').get(req.params.id);
  if (g) { db.transaction(() => { db.prepare("UPDATE app_gameconfigs SET active=0 WHERE game=?").run(g.game); db.prepare('UPDATE app_gameconfigs SET active=1 WHERE id=?').run(g.id); })(); await log('panel', 'GameConfig Fortnite : version activée', { actor: actor(req), details: `v${g.version}` }); }
  res.redirect('/admin/app/gameconfig');
}));
r.post('/gameconfig/deactivate', wrap(async (req, res) => { db.prepare("UPDATE app_gameconfigs SET active=0 WHERE game='fortnite'").run(); await log('panel', 'GameConfig Fortnite : distribution arrêtée', { actor: actor(req) }); res.redirect('/admin/app/gameconfig'); }));

/* ---------------- Versions de l'application ---------------- */
r.get('/releases', (req, res) => page(res, 'releases', { rows: db.prepare('SELECT * FROM app_releases ORDER BY created_at DESC').all(), title: 'Versions & mises à jour' }));
r.post('/releases', wrap(async (req, res) => {
  const b = req.body, errs = [];
  if (!semver.valid(b.version)) errs.push('Version invalide (x.y.z).');
  if (!/^https:\/\/\S+$/.test(String(b.url || ''))) errs.push('URL de téléchargement https:// requise.');
  if (!/^[a-f0-9]{64}$/i.test(String(b.sha256 || ''))) errs.push('SHA-256 invalide (64 caractères hexadécimaux).');
  if (errs.length) return back(res, '/admin/app/releases', '❌ ' + errs.join(' '));
  try {
    db.prepare('INSERT INTO app_releases(version,channel,url,sha256,size,changelog,mandatory,active,created_at) VALUES(?,?,?,?,?,?,?,1,?)')
      .run(b.version, b.channel === 'beta' ? 'beta' : 'stable', b.url, b.sha256.toLowerCase(), parseInt(b.size, 10) || null, String(b.changelog || '').slice(0, 3000), b.mandatory === 'on' ? 1 : 0, Date.now());
  } catch { return back(res, '/admin/app/releases', '❌ Cette version existe déjà sur ce canal.'); }
  await log('panel', 'Version publiée', { actor: actor(req), details: `${b.version} (${b.channel})` });
  back(res, '/admin/app/releases', '✅ Version publiée.');
}));
r.post('/releases/:id/toggle', wrap(async (req, res) => { // retour arrière : désactiver une version défectueuse
  const x = db.prepare('SELECT * FROM app_releases WHERE id=?').get(req.params.id);
  if (x) { db.prepare('UPDATE app_releases SET active=? WHERE id=?').run(x.active ? 0 : 1, x.id); await log('panel', x.active ? 'Version retirée' : 'Version réactivée', { actor: actor(req), details: x.version }); }
  res.redirect('/admin/app/releases');
}));

/* ---------------- Annonces, modules, maintenance ---------------- */
r.get('/content', (req, res) => page(res, 'content', { ann: db.prepare('SELECT * FROM app_announcements ORDER BY id DESC LIMIT 50').all(), s: settings, title: 'Annonces & réglages' }));
r.post('/announcements', wrap(async (req, res) => {
  const t = String(req.body.title || '').trim().slice(0, 100), b = String(req.body.body || '').trim().slice(0, 1000);
  if (!t || !b) return back(res, '/admin/app/content', '❌ Titre et message requis.');
  db.prepare('INSERT INTO app_announcements(title,body,level,active,created_at) VALUES(?,?,?,1,?)').run(t, b, ['info', 'warn', 'critical'].includes(req.body.level) ? req.body.level : 'info', Date.now());
  await log('panel', 'Annonce publiée (application)', { actor: actor(req), details: t }); res.redirect('/admin/app/content');
}));
r.post('/announcements/:id/toggle', wrap(async (req, res) => { db.prepare('UPDATE app_announcements SET active=1-active WHERE id=?').run(req.params.id); res.redirect('/admin/app/content'); }));
r.post('/settings', wrap(async (req, res) => {
  let modules = '{}';
  try { const m = JSON.parse(String(req.body.modules || '{}')); if (typeof m !== 'object' || Array.isArray(m) || Object.values(m).some((v) => typeof v !== 'boolean')) throw 0; modules = JSON.stringify(m); } catch { return back(res, '/admin/app/content', '❌ Modules : JSON de booléens attendu, ex : {"bios": true}.'); }
  if (!semver.valid(req.body.min_version)) return back(res, '/admin/app/content', '❌ Version minimale invalide.');
  settings.set('app.maintenance', req.body.maintenance === 'on' ? '1' : '0'); settings.set('app.min_version', req.body.min_version); settings.set('app.modules', modules);
  await log('panel', 'Réglages de l’application modifiés', { actor: actor(req), details: `maintenance=${req.body.maintenance === 'on'} min=${req.body.min_version}` });
  back(res, '/admin/app/content', '✅ Réglages enregistrés.');
}));

/* ---------------- Licences (Supabase) ---------------- */
r.get('/licenses', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim(); let rows = [], err = '';
  if (licenses.enabled()) { try { rows = await licenses.list({ q }); } catch (e) { err = e.message; } } else err = 'Supabase non configuré.';
  const acts = Object.fromEntries(db.prepare('SELECT license_key k, COUNT(*) n, MAX(device_name) d FROM app_activations GROUP BY license_key').all().map((a) => [a.k, a]));
  page(res, 'licenses', { rows, q, err, acts, TYPES: licenses.TYPES, title: 'Licences' });
}));
r.post('/licenses/new', wrap(async (req, res) => {
  const type = req.body.type, owner = String(req.body.discord_id || '').trim();
  if (!['one_time', 'week', 'month', 'lifetime'].includes(type) || (owner && !/^\d{15,22}$/.test(owner))) return back(res, '/admin/app/licenses', '❌ Paramètres invalides.');
  try { const l = await licenses.createLicense({ type, discordId: owner || null, productName: 'Clé manuelle', note: `Panel — ${actor(req)}` }); await log('panel', 'Licence créée', { actor: actor(req), details: `${licenses.TYPES[type]} — ${l.key.slice(0, 10)}…` }); back(res, '/admin/app/licenses', `✅ Clé créée : ${l.key}`); }
  catch (e) { back(res, '/admin/app/licenses', '❌ ' + e.message); }
}));
r.post('/licenses/:key/:op', wrap(async (req, res) => {
  const { key, op } = req.params;
  if (!licenses.validKey(key)) return back(res, '/admin/app/licenses', '❌ Clé invalide.');
  try {
    if (op === 'revoke') await licenses.setStatus(key, 'revoked');
    else if (op === 'suspend') await licenses.setStatus(key, 'suspended');
    else if (op === 'restore') await licenses.setStatus(key, 'active');
    else if (op === 'reset-hwid') { await licenses.resetHwid(key); db.prepare('DELETE FROM app_activations WHERE license_key=?').run(licenses.normalize(key)); }
    else if (op === 'renew') { const d = parseInt(req.body.days, 10); if (!(d >= 1 && d <= 366)) throw new Error('Durée : 1 à 366 jours.'); await licenses.renew(key, d); }
    else return back(res, '/admin/app/licenses');
    await log('panel', `Licence : ${op}`, { actor: actor(req), details: `${licenses.normalize(key).slice(0, 10)}…` });
    back(res, '/admin/app/licenses', '✅ Fait.');
  } catch (e) { back(res, '/admin/app/licenses', '❌ ' + e.message); }
}));

module.exports = r;
