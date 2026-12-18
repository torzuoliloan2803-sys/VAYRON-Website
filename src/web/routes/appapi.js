/**
 * API centrale pour VAYRON OPTIMIZER (/api/app/*). Authentification : jeton d'application obtenu par connexion Discord (flux « device »).
 * Toutes les réponses de contenu sont SIGNÉES (Ed25519) : l'application vérifie la signature avant d'utiliser quoi que ce soit.
 */
const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../../db');
const config = require('../../config');
const settings = require('../../settings');
const licenses = require('../../licenses');
const sign = require('../../app/sign');
const semver = require('../../app/semver');
const { validateOptimization } = require('../../app/validate');
const { evalLicense, buildLicensePayload } = require('../../app/license-eval');
const { log } = require('../../logger');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const HWID_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = () => {
  const r = express.Router();
  r.use(express.json({ limit: '100kb' }));
  const lim = (n, ms = 60_000) => rateLimit({ windowMs: ms, limit: n, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
  const sendSigned = (res, obj) => {
    if (!config.app.signingKey) return res.status(503).json({ error: 'signing_not_configured' });
    res.json(sign.signed(config.app.signingKey, obj));
  };

  /* ---------- Authentification Discord (flux « device ») ---------- */
  r.post('/auth/device/start', lim(20), (req, res) => {
    const device = crypto.randomBytes(32).toString('hex');
    const pick = () => Array.from(crypto.randomBytes(4), (b) => ALPHA[b % 32]).join('');
    const userCode = `${pick()}-${pick()}`, now = Date.now();
    db.prepare('DELETE FROM app_device_codes WHERE expires_at < ?').run(now);
    db.prepare('INSERT INTO app_device_codes(device_hash,user_code,status,created_at,expires_at) VALUES(?,?,?,?,?)').run(sha(device), userCode, 'pending', now, now + 600_000);
    res.json({ device_code: device, user_code: userCode, verification_url: `${config.web.baseUrl}/app/link?code=${userCode}`, expires_in: 600, interval: 3 });
  });

  r.post('/auth/device/poll', lim(60), (req, res) => {
    const dc = String((req.body || {}).device_code || '');
    if (!/^[a-f0-9]{64}$/.test(dc)) return res.status(400).json({ error: 'invalid_request' });
    const row = db.prepare('SELECT * FROM app_device_codes WHERE device_hash=?').get(sha(dc));
    if (!row || row.expires_at < Date.now()) return res.json({ status: 'expired' });
    if (row.status === 'denied') { db.prepare('DELETE FROM app_device_codes WHERE device_hash=?').run(row.device_hash); return res.json({ status: 'denied' }); }
    if (row.status !== 'approved') return res.json({ status: 'pending' });
    const token = crypto.randomBytes(32).toString('hex'), now = Date.now(), exp = now + 30 * 864e5;
    db.prepare('DELETE FROM app_device_codes WHERE device_hash=?').run(row.device_hash);
    db.prepare('INSERT INTO app_tokens(token_hash,user_id,username,avatar,created_at,expires_at,last_seen) VALUES(?,?,?,?,?,?,?)').run(sha(token), row.user_id, row.username, row.avatar, now, exp, now);
    res.json({ status: 'ok', token, expires_at: exp, user: { id: row.user_id, username: row.username, avatar: row.avatar } });
  });

  function appAuth(req, res, next) {
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '');
    const row = m && db.prepare('SELECT * FROM app_tokens WHERE token_hash=? AND expires_at>?').get(sha(m[1]), Date.now());
    if (!row) return res.status(401).json({ error: 'unauthorized' });
    db.prepare('UPDATE app_tokens SET last_seen=? WHERE token_hash=?').run(Date.now(), row.token_hash);
    req.appUser = row; req.tokenHash = row.token_hash; next();
  }

  r.post('/auth/logout', appAuth, (req, res) => { db.prepare('DELETE FROM app_tokens WHERE token_hash=?').run(req.tokenHash); res.json({ ok: true }); });
  r.get('/me', appAuth, (req, res) => res.json({ user: { id: req.appUser.user_id, username: req.appUser.username, avatar: req.appUser.avatar } }));

  /* ---------- Licences : liées au compte Discord ET au HWID ---------- */
  const evalOpts = { oneTimeHours: config.app.oneTimeHours };
  const grant = (lic, user, hwid) => {
    const ev = evalLicense(lic, hwid, evalOpts);
    if (!ev.ok) return { error: ev.error };
    return { token: sign.signed(config.app.signingKey, buildLicensePayload({ lic, uid: user, hwid, until: ev.until })) };
  };
  const guardCfg = (res) => {
    if (!licenses.enabled()) { res.status(503).json({ error: 'licenses_unavailable' }); return false; }
    if (!config.app.signingKey) { res.status(503).json({ error: 'signing_not_configured' }); return false; }
    return true;
  };

  r.post('/license/activate', appAuth, lim(15), wrap(async (req, res) => {
    if (!guardCfg(res)) return;
    const { key, hwid, device_name } = req.body || {};
    if (!licenses.validKey(key) || !HWID_RE.test(String(hwid || ''))) return res.status(400).json({ error: 'invalid_request' });
    const uid = req.appUser.user_id;
    let lic = await licenses.getLicense(key);
    if (!lic) return res.status(404).json({ error: 'invalid_key' });
    if (lic.discord_id && lic.discord_id !== uid) {
      await log('security', 'Licence : tentative avec la clé d’un autre compte', { actor: uid, details: `${lic.key.slice(0, 10)}… (propriétaire <@${lic.discord_id}>)` });
      return res.status(403).json({ error: 'not_owner' });
    }
    const known = db.prepare('SELECT 1 FROM app_activations WHERE user_id=? AND license_key=? AND hwid=?').get(uid, lic.key, hwid);
    if (!known) {
      const out = await licenses.redeem(key, hwid); // liaison atomique au HWID (côté base)
      if (!out?.ok) return res.status(403).json({ error: out?.error || 'refused' });
      if (!lic.discord_id) await licenses.claimOwner(lic.key, uid);
      db.prepare('INSERT INTO app_activations(user_id,license_key,hwid,device_name,first_at,last_check) VALUES(?,?,?,?,?,?)').run(uid, lic.key, hwid, String(device_name || '').slice(0, 60) || null, Date.now(), Date.now());
      await log('panel', 'Licence activée dans l’application', { actor: uid, details: `${lic.key.slice(0, 10)}… (${lic.type})` });
      lic = await licenses.getLicense(key);
    }
    const g = grant(lic, uid, hwid);
    if (g.error) return res.status(403).json({ error: g.error });
    db.prepare('UPDATE app_activations SET last_check=? WHERE user_id=? AND license_key=? AND hwid=?').run(Date.now(), uid, lic.key, hwid);
    res.json({ ok: true, license: g.token });
  }));

  r.post('/license/check', appAuth, lim(30), wrap(async (req, res) => {
    if (!guardCfg(res)) return;
    const hwid = String((req.body || {}).hwid || '');
    if (!HWID_RE.test(hwid)) return res.status(400).json({ error: 'invalid_request' });
    const acts = db.prepare('SELECT * FROM app_activations WHERE user_id=? AND hwid=? ORDER BY first_at DESC').all(req.appUser.user_id, hwid);
    if (!acts.length) return res.status(404).json({ error: 'not_activated' });
    let lastErr = 'invalid_key';
    for (const a of acts) {
      let lic;
      try { lic = await licenses.getLicense(a.license_key); } catch { return res.status(503).json({ error: 'service_unavailable' }); } // l'app utilise sa période de grâce
      if (lic?.discord_id && lic.discord_id !== req.appUser.user_id) { lastErr = 'not_owner'; continue; }
      const g = grant(lic, req.appUser.user_id, hwid);
      if (g.error) { lastErr = g.error; continue; }
      db.prepare('UPDATE app_activations SET last_check=? WHERE id=?').run(Date.now(), a.id);
      return res.json({ ok: true, license: g.token });
    }
    res.status(403).json({ error: lastErr });
  }));

  /* Accès aux contenus réservé aux licences valides (résultat mis en cache 5 min). */
  const cache = new Map();
  const licensed = wrap(async (req, res, next) => {
    const uid = req.appUser.user_id, c = cache.get(uid);
    if (c && c.exp > Date.now()) return c.ok ? next() : res.status(403).json({ error: 'license_required' });
    let ok = false;
    for (const a of db.prepare('SELECT * FROM app_activations WHERE user_id=?').all(uid)) {
      try { const lic = await licenses.getLicense(a.license_key); if (evalLicense(lic, a.hwid, evalOpts).ok && (!lic.discord_id || lic.discord_id === uid)) { ok = true; break; } }
      catch { if (a.last_check && Date.now() - a.last_check < 7 * 864e5) { ok = true; break; } } // Supabase injoignable : période de grâce
    }
    cache.set(uid, { ok, exp: Date.now() + 300_000 });
    ok ? next() : res.status(403).json({ error: 'license_required' });
  });

  /* ---------- Contenus distribués (signés) ---------- */
  r.get('/catalog', appAuth, licensed, lim(30), (req, res) => {
    const rows = db.prepare('SELECT data, updated_at FROM app_optimizations WHERE enabled=1').all();
    const items = rows.map((x) => JSON.parse(x.data)).filter((o) => validateOptimization(o).length === 0);
    sendSigned(res, { version: Math.max(0, ...rows.map((x) => x.updated_at)), generated_at: Date.now(), items });
  });

  r.get('/games', appAuth, licensed, lim(30), (req, res) => {
    const rows = db.prepare('SELECT * FROM app_games WHERE enabled=1').all();
    sendSigned(res, { version: Math.max(0, ...rows.map((x) => x.updated_at)), games: rows.map((g) => ({
      slug: g.slug, name: g.name, processes: g.processes.split(',').map((s) => s.trim()).filter(Boolean),
      optimizations: g.optimization_ids.split(',').map((s) => s.trim()).filter(Boolean), notes: g.notes })) });
  });

  r.get('/gameconfig/:game', appAuth, licensed, lim(30), (req, res) => {
    const g = db.prepare('SELECT * FROM app_gameconfigs WHERE game=? AND active=1').get(String(req.params.game).slice(0, 40));
    if (!g) return res.status(404).json({ error: 'no_gameconfig' });
    sendSigned(res, { game: g.game, version: g.version, sha256: g.sha256, content: g.content, notes: g.notes });
  });

  r.get('/config', appAuth, lim(60), (req, res) => {
    let modules = {}; try { modules = JSON.parse(settings.get('app.modules')) || {}; } catch {}
    sendSigned(res, { maintenance: settings.bool('app.maintenance'), min_version: settings.get('app.min_version'), modules,
      announcements: db.prepare('SELECT id,title,body,level,created_at FROM app_announcements WHERE active=1 ORDER BY id DESC LIMIT 10').all(), server_time: Date.now() });
  });

  r.get('/update/check', appAuth, lim(30), (req, res) => {
    const cur = String(req.query.version || '0.0.0'), channel = req.query.channel === 'beta' ? 'beta' : 'stable';
    if (!semver.valid(cur)) return res.status(400).json({ error: 'invalid_request' });
    const rel = db.prepare('SELECT * FROM app_releases WHERE active=1 AND channel=?').all(channel).filter((x) => semver.cmp(x.version, cur) > 0).sort((a, b) => semver.cmp(b.version, a.version))[0];
    sendSigned(res, rel ? { available: true, release: { version: rel.version, channel, url: rel.url, sha256: rel.sha256, size: rel.size, changelog: rel.changelog, mandatory: !!rel.mandatory } } : { available: false });
  });

  /* ---------- Journaux d'erreurs (minimaux, sans donnée personnelle) ---------- */
  r.post('/log', appAuth, lim(20), (req, res) => {
    const b = req.body || {};
    db.prepare('INSERT INTO app_logs(user_id,level,module,message,app_version,created_at) VALUES(?,?,?,?,?,?)')
      .run(req.appUser.user_id, ['info', 'warn', 'error'].includes(b.level) ? b.level : 'info', String(b.module || '').slice(0, 40), String(b.message || '').slice(0, 500), String(b.version || '').slice(0, 20), Date.now());
    res.json({ ok: true });
  });

  r.use((req, res) => res.status(404).json({ error: 'not_found' }));
  r.use((err, req, res, next) => { console.error('[api/app]', err.message); res.status(500).json({ error: 'server_error' }); }); // eslint-disable-line
  return r;
};
