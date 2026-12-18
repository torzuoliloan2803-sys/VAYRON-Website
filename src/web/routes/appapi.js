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
const { log, getClient } = require('../../logger');
const { hasOwnerRole, permsOfMember, invalidateStaffRoles } = require('../../permissions');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const HWID_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = () => {
  const r = express.Router();
  r.use(express.json({ limit: '100kb' }));
  const lim = (n, ms = 60_000) => rateLimit({ windowMs: ms, limit: n, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
  const isBlacklisted = (uid, hwid = null) => {
    if (db.prepare('SELECT 1 FROM app_blacklist WHERE user_id=? LIMIT 1').get(uid)) return true;
    return !!(hwid && db.prepare('SELECT 1 FROM app_blacklist WHERE hwid=? LIMIT 1').get(hwid));
  };
  const guild = () => getClient()?.guilds.cache.get(config.discord.guildId);
  const loadGuildMember = async (id) => {
    const g = guild();
    if (!g) return { g: null, member: null };
    const member = await g.members.fetch({ user: id, force: true }).catch(() => null);
    return { g, member };
  };
  const staffGuard = (...permissions) => wrap(async (req, res, next) => {
    const { member } = await loadGuildMember(req.appUser.user_id);
    const perms = permsOfMember(member);
    if (!member || (!hasOwnerRole(member) && !permissions.every(permission => perms.has(permission)))) return res.status(403).json({ error: 'staff_forbidden' });
    req.staffMember = member; req.staffPerms = perms; req.staffIsOwner = hasOwnerRole(member);
    next();
  });
  const sendSigned = (res, obj) => {
    if (!config.app.signingKey) return res.status(503).json({ error: 'signing_not_configured' });
    res.json(sign.signed(config.app.signingKey, obj));
  };

  /* ---------- Authentification Discord (flux « device ») ---------- */
  r.post('/auth/device/start', lim(20), (req, res) => {
    const hwid = String(req.body?.hwid || '');
    if (!HWID_RE.test(hwid)) return res.status(400).json({ error: 'invalid_hwid' });
    if (isBlacklisted('', hwid)) return res.status(403).json({ error: 'blacklisted' });
    const device = crypto.randomBytes(32).toString('hex');
    const pick = () => Array.from(crypto.randomBytes(4), (b) => ALPHA[b % 32]).join('');
    const userCode = `${pick()}-${pick()}`, now = Date.now();
    db.prepare('DELETE FROM app_device_codes WHERE expires_at < ?').run(now);
    db.prepare('INSERT INTO app_device_codes(device_hash,user_code,hwid,status,created_at,expires_at) VALUES(?,?,?,?,?,?)').run(sha(device), userCode, hwid, 'pending', now, now + 600_000);
    res.json({ device_code: device, user_code: userCode, verification_url: `${config.web.baseUrl}/app/link?code=${userCode}`, expires_in: 600, interval: 3 });
  });

  r.post('/auth/device/poll', lim(60), (req, res) => {
    const dc = String((req.body || {}).device_code || '');
    if (!/^[a-f0-9]{64}$/.test(dc)) return res.status(400).json({ error: 'invalid_request' });
    const row = db.prepare('SELECT * FROM app_device_codes WHERE device_hash=?').get(sha(dc));
    if (!row || row.expires_at < Date.now()) return res.json({ status: 'expired' });
    if (row.status === 'denied') { db.prepare('DELETE FROM app_device_codes WHERE device_hash=?').run(row.device_hash); return res.json({ status: 'denied' }); }
    if (row.status !== 'approved') return res.json({ status: 'pending' });
    if (isBlacklisted(row.user_id, row.hwid)) { db.prepare('DELETE FROM app_device_codes WHERE device_hash=?').run(row.device_hash); return res.json({ status: 'blacklisted' }); }
    const token = crypto.randomBytes(32).toString('hex'), now = Date.now(), exp = now + 30 * 864e5;
    db.prepare('DELETE FROM app_device_codes WHERE device_hash=?').run(row.device_hash);
    db.prepare('INSERT INTO app_tokens(token_hash,user_id,username,avatar,hwid,created_at,expires_at,last_seen) VALUES(?,?,?,?,?,?,?,?)').run(sha(token), row.user_id, row.username, row.avatar, row.hwid, now, exp, now);
    res.json({ status: 'ok', token, expires_at: exp, user: { id: row.user_id, username: row.username, avatar: row.avatar } });
  });

  function appAuth(req, res, next) {
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '');
    const row = m && db.prepare('SELECT * FROM app_tokens WHERE token_hash=? AND expires_at>?').get(sha(m[1]), Date.now());
    if (!row) return res.status(401).json({ error: 'unauthorized' });
    if (!HWID_RE.test(String(row.hwid || ''))) return res.status(403).json({ error: 'device_binding_required' });
    if (isBlacklisted(row.user_id, row.hwid)) return res.status(403).json({ error: 'blacklisted' });
    db.prepare('UPDATE app_tokens SET last_seen=? WHERE token_hash=?').run(Date.now(), row.token_hash);
    req.appUser = row; req.tokenHash = row.token_hash; next();
  }

  r.post('/auth/logout', appAuth, (req, res) => { db.prepare('DELETE FROM app_tokens WHERE token_hash=?').run(req.tokenHash); res.json({ ok: true }); });
  r.get('/me', appAuth, wrap(async (req, res) => {
    const uid = req.appUser.user_id;
    const { member } = await loadGuildMember(uid);
    const roles = member ? member.roles.cache.filter(x => x.id !== member.guild.id).map(x => ({ id: x.id, name: x.name, color: x.hexColor })) : [];
    const acts = db.prepare('SELECT * FROM app_activations WHERE user_id=? AND hwid=? ORDER BY first_at DESC').all(uid, req.appUser.hwid);
    let license = { status: 'inactive', expires_at: null, type: null };
    for (const a of acts) {
      try {
        const lic = await licenses.getLicense(a.license_key);
        if (lic) {
          const ev = evalLicense(lic, a.hwid, evalOpts);
          license = { status: ev.ok ? 'active' : (lic.status || ev.error || 'inactive'), expires_at: ev.until ? new Date(ev.until).toISOString() : null, type: lic.type || null };
          if (ev.ok) break;
        }
      } catch { license = { status: 'unavailable', expires_at: null, type: null }; }
    }
    res.json({ user: { id: uid, username: req.appUser.username, avatar: req.appUser.avatar }, roles,
      discord_connected: !!member, blacklisted: isBlacklisted(uid, req.appUser.hwid), license });
  }));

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
    if (req.appUser.hwid !== hwid) return res.status(403).json({ error: 'device_mismatch' });
    if (isBlacklisted(uid, hwid)) return res.status(403).json({ error: 'blacklisted' });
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
    if (req.appUser.hwid !== hwid) return res.status(403).json({ error: 'device_mismatch' });
    if (isBlacklisted(req.appUser.user_id, hwid)) return res.status(403).json({ error: 'blacklisted' });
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
    const uid = req.appUser.user_id, hwid = req.appUser.hwid, cacheKey = uid + ':' + hwid;
    if (isBlacklisted(uid, hwid)) { cache.delete(cacheKey); return res.status(403).json({ error: 'blacklisted' }); }
    const activations = db.prepare('SELECT * FROM app_activations WHERE user_id=? AND hwid=?').all(uid, hwid);
    const c = cache.get(cacheKey);
    if (c && c.exp > Date.now()) return c.ok ? next() : res.status(403).json({ error: 'license_required' });
    let ok = false;
    for (const a of activations) {
      try { const lic = await licenses.getLicense(a.license_key); if (evalLicense(lic, a.hwid, evalOpts).ok && (!lic.discord_id || lic.discord_id === uid)) { ok = true; break; } }
      catch { if (a.last_check && Date.now() - a.last_check < 7 * 864e5) { ok = true; break; } } // Supabase injoignable : période de grâce
    }
    cache.set(cacheKey, { ok, exp: Date.now() + 300_000 });
    ok ? next() : res.status(403).json({ error: 'license_required' });
  });


  /* ---------- Panel staff intégré à l'application ---------- */
  r.get('/staff/access', appAuth, staffGuard('app.staff'), (req, res) => {
    res.json({ ok: true, owner: req.staffIsOwner, permissions: [...req.staffPerms] });
  });

  r.get('/staff/users/:id', appAuth, staffGuard('app.staff'), wrap(async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^\\d{15,22}$/.test(id)) return res.status(400).json({ error: 'invalid_user_id' });
    const g = guild();
    if (!g) return res.status(503).json({ error: 'discord_unavailable' });
    const member = await g.members.fetch({ user: id, force: true }).catch(() => null);
    const user = await getClient().users.fetch(id).catch(() => null);
    if (!user) return res.status(404).json({ error: 'user_not_found' });
    res.json({ user: { id: id, username: user.username, avatar: user.displayAvatarURL({ size: 128 }) },
      roles: member ? member.roles.cache.filter(x => x.id !== g.id).map(x => ({ id: x.id, name: x.name, color: x.hexColor })) : [] });
  }));

  r.post('/staff/users/:id/roles', appAuth, staffGuard('app.staff', 'members.roles'), wrap(async (req, res) => {
    const id = String(req.params.id || ''), roleId = String(req.body?.role_id || ''), action = String(req.body?.action || '');
    if (!/^\\d{15,22}$/.test(id) || !/^\\d{15,22}$/.test(roleId) || !['add', 'remove'].includes(action)) return res.status(400).json({ error: 'invalid_request' });
    const g = guild(), bot = g?.members.me;
    if (!g || !bot) return res.status(503).json({ error: 'discord_unavailable' });
    const target = await g.members.fetch(id).catch(() => null);
    const role = await g.roles.fetch(roleId).catch(() => null);
    if (!target || !role) return res.status(404).json({ error: 'member_or_role_not_found' });
    if (role.managed || role.id === g.id || role.position >= bot.roles.highest.position) return res.status(403).json({ error: 'role_not_assignable' });
    const configuredRole = db.prepare('SELECT perms FROM staff_roles WHERE role_id=?').get(roleId);
    const protectedRole = [config.roles.owner, config.roles.coOwner].includes(roleId) || String(configuredRole?.perms || '').split(',').includes('app.staff');
    if (protectedRole && !req.staffIsOwner) return res.status(403).json({ error: 'protected_role' });
    if (hasOwnerRole(target) && !req.staffIsOwner) return res.status(403).json({ error: 'protected_member' });
    if (action === 'add') await target.roles.add(role, 'Gestion depuis VAYRON');
    else await target.roles.remove(role, 'Gestion depuis VAYRON');
    await log('security', 'Rôle Discord modifié depuis VAYRON', { actor: req.appUser.user_id, details: action + ' ' + role.name + ' à ' + id });
    res.json({ ok: true });
  }));

  r.get('/staff/permissions/roles', appAuth, staffGuard('app.staff'), (req, res) => {
    if (!req.staffIsOwner) return res.status(403).json({ error: 'owner_only' });
    res.json({ roles: db.prepare('SELECT role_id,title,perms FROM staff_roles ORDER BY title').all()
      .map(row => ({ ...row, app_staff: row.perms.split(',').includes('app.staff') })) });
  });

  r.post('/staff/permissions/roles', appAuth, staffGuard('app.staff'), wrap(async (req, res) => {
    if (!req.staffIsOwner) return res.status(403).json({ error: 'owner_only' });
    const roleId = String(req.body?.role_id || ''), enabled = req.body?.enabled === true;
    if (!/^\\d{15,22}$/.test(roleId)) return res.status(400).json({ error: 'invalid_role_id' });
    const g = guild(), role = await g?.roles.fetch(roleId).catch(() => null);
    if (!role || role.managed || role.id === g.id) return res.status(404).json({ error: 'role_not_found_or_managed' });
    const old = db.prepare('SELECT * FROM staff_roles WHERE role_id=?').get(roleId);
    const perms = new Set(String(old?.perms || '').split(',').filter(Boolean));
    if (enabled) perms.add('app.staff'); else perms.delete('app.staff');
    const csv = [...perms].join(',');
    if (!old && enabled) db.prepare('INSERT INTO staff_roles(role_id,title,level,perms,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(roleId, role.name, 1, csv, req.appUser.user_id, Date.now(), req.appUser.user_id, Date.now());
    else if (old && csv) db.prepare('UPDATE staff_roles SET title=?,perms=?,updated_by=?,updated_at=? WHERE role_id=?')
      .run(role.name, csv, req.appUser.user_id, Date.now(), roleId);
    else if (old) db.prepare('DELETE FROM staff_roles WHERE role_id=?').run(roleId);
    invalidateStaffRoles();
    await log('security', 'Permission panel application modifiée', { actor: req.appUser.user_id, details: role.name + ' (' + roleId + ') : ' + (enabled ? 'activée' : 'retirée') });
    res.json({ ok: true, role_id: roleId, enabled });
  }));

  r.get('/staff/blacklist', appAuth, staffGuard('app.staff'), (req, res) => {
    if (!req.staffIsOwner) return res.status(403).json({ error: 'owner_only' });
    res.json({ items: db.prepare('SELECT id,user_id,hwid,reason,actor_id,created_at FROM app_blacklist ORDER BY id DESC LIMIT 300').all() });
  });

  r.post('/staff/blacklist', appAuth, staffGuard('app.staff'), wrap(async (req, res) => {
    if (!req.staffIsOwner) return res.status(403).json({ error: 'owner_only' });
    const uid = String(req.body?.user_id || ''), hwid = String(req.body?.hwid || ''), reason = String(req.body?.reason || '').trim().slice(0, 500);
    if ((uid && !/^\\d{15,22}$/.test(uid)) || (hwid && !HWID_RE.test(hwid)) || (!uid && !hwid) || !reason) return res.status(400).json({ error: 'invalid_request' });
    if (hwid && hwid === req.appUser.hwid) return res.status(403).json({ error: 'cannot_blacklist_own_device' });
    if (uid && /^\\d{15,22}$/.test(uid)) {
      const member = await guild()?.members.fetch({ user: uid, force: true }).catch(() => null);
      if (member && hasOwnerRole(member)) return res.status(403).json({ error: 'protected_member' });
    }
    const now = Date.now(), actor = req.appUser.user_id, batchId = crypto.randomBytes(16).toString('hex');
    const acts = uid ? db.prepare('SELECT DISTINCT hwid,license_key FROM app_activations WHERE user_id=?').all(uid)
      : db.prepare('SELECT DISTINCT hwid,license_key FROM app_activations WHERE hwid=?').all(hwid);
    if (acts.some(a => a.hwid === req.appUser.hwid)) return res.status(403).json({ error: 'cannot_blacklist_own_device' });
    const tx = db.transaction(() => {
      if (uid) {
        db.prepare('INSERT INTO app_blacklist(batch_id,user_id,reason,actor_id,created_at) VALUES(?,?,?,?,?)').run(batchId, uid, reason, actor, now);
        db.prepare('DELETE FROM app_tokens WHERE user_id=?').run(uid);
        db.prepare('DELETE FROM app_device_codes WHERE user_id=?').run(uid);
      }
      const devices = new Set([...(hwid ? [hwid] : []), ...acts.map(x => x.hwid)]);
      for (const device of devices) {
        db.prepare('INSERT INTO app_blacklist(batch_id,hwid,reason,actor_id,created_at) VALUES(?,?,?,?,?)').run(batchId, device, reason, actor, now);
        db.prepare('DELETE FROM app_tokens WHERE hwid=?').run(device);
        db.prepare('DELETE FROM app_device_codes WHERE hwid=?').run(device);
      }
    });
    tx();
    const keys = new Set(acts.map(x => x.license_key));
    let licenseLookupFailed = false;
    if (uid) {
      try { for (const lic of await licenses.list({ q: uid, limit: 300 })) keys.add(lic.key); }
      catch { licenseLookupFailed = true; }
    }
    const revokeResults = await Promise.allSettled([...keys].map(key => licenses.revokeLicense(key)));
    const revokeFailures = revokeResults.filter(x => x.status === 'rejected').length + (licenseLookupFailed ? 1 : 0);
    cache.clear();
    await log('security', 'Utilisateur / appareil blacklisté dans VAYRON', { actor: actor, details: 'Compte: ' + (uid || '—') + '; appareils: ' + acts.length + '; licences révoquées: ' + keys.size + '; motif: ' + reason });
    res.json({ ok: revokeFailures === 0, revoked_licenses: revokeResults.filter(x => x.status === 'fulfilled').length, revoke_failures: revokeFailures, license_lookup_failed: licenseLookupFailed, blocked_devices: new Set(acts.map(x => x.hwid)).size + (hwid ? 1 : 0) });
  }));

  r.delete('/staff/blacklist/:id', appAuth, staffGuard('app.staff'), (req, res) => {
    if (!req.staffIsOwner) return res.status(403).json({ error: 'owner_only' });
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'invalid_id' });
    const entry = db.prepare('SELECT batch_id FROM app_blacklist WHERE id=?').get(id);
    if (!entry) return res.status(404).json({ error: 'entry_not_found' });
    if (entry.batch_id) db.prepare('DELETE FROM app_blacklist WHERE batch_id=?').run(entry.batch_id);
    else db.prepare('DELETE FROM app_blacklist WHERE id=?').run(id);
    cache.clear();
    res.json({ ok: true });
  });

  r.get('/staff/chat', appAuth, staffGuard('app.staff'), (req, res) => {
    const after = Math.max(0, Number(req.query.after) || 0);
    res.json({ messages: db.prepare('SELECT id,user_id,username,avatar,message,created_at FROM app_staff_messages WHERE id>? ORDER BY id ASC LIMIT 100').all(after) });
  });

  r.post('/staff/chat', appAuth, staffGuard('app.staff'), (req, res) => {
    const message = String(req.body?.message || '').trim().slice(0, 1000);
    if (!message) return res.status(400).json({ error: 'empty_message' });
    const result = db.prepare('INSERT INTO app_staff_messages(user_id,username,avatar,message,created_at) VALUES(?,?,?,?,?)')
      .run(req.appUser.user_id, req.appUser.username, req.appUser.avatar, message, Date.now());
    res.json({ ok: true, id: Number(result.lastInsertRowid) });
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
