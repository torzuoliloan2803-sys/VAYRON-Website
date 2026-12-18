const crypto = require('crypto');
const db = require('../db');
const config = require('../config');
const { hasOwnerRole, isStaff, permsOfMember } = require('../permissions');
const { resolvePerms } = require('../staffperms');
const { log } = require('../logger');

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: config.https, path: '/' };

module.exports = function makeAuth(client) {
  const cache = new Map();

  /** Niveau d'accès réel (rôles Discord du serveur VAYRON, via le bot) : 'owner' | 'staff' | 'none'. */
  async function levelOf(userId, force = false) {
    const c = cache.get(userId);
    if (!force && c && c.exp > Date.now()) return c.v;
    let v = 'none';
    const guild = client.guilds.cache.get(config.discord.guildId);
    if (guild) {
      try { const m = await guild.members.fetch({ user: userId, force }); v = hasOwnerRole(m) ? 'owner' : isStaff(m) ? 'staff' : 'none'; } catch { v = 'none'; }
    }
    cache.set(userId, { v, exp: Date.now() + 30_000 });
    return v;
  }
  /** OWNER / CO-OWNER ? (panel boutique / application) */
  const isOwnerStaff = async (userId, force = false) => (await levelOf(userId, force)) === 'owner';

  function createSession(res, user) {
    const sid = crypto.randomBytes(32).toString('hex');
    const exp = Date.now() + config.web.sessionDays * 864e5;
    db.prepare('INSERT INTO sessions(id,user_id,username,avatar,csrf,expires_at) VALUES(?,?,?,?,?,?)')
      .run(hash(sid), user.id, user.username, user.avatar, crypto.randomBytes(24).toString('hex'), exp);
    res.cookie('sid', sid, { ...cookieOpts, maxAge: config.web.sessionDays * 864e5 });
  }

  function destroySession(req, res) {
    if (req.cookies.sid) db.prepare('DELETE FROM sessions WHERE id=?').run(hash(req.cookies.sid));
    res.clearCookie('sid', cookieOpts);
  }

  async function loadSession(req, res, next) {
    try {
      Object.assign(res.locals, { title: '', user: null, csrf: '', isStaff: false, isPanel: false, flash: req.cookies.flash || '' });
      if (req.cookies.flash) res.clearCookie('flash');
      res.flash = (msg) => res.cookie('flash', msg, { ...cookieOpts, maxAge: 15_000 });
      req.session = null;
      const sid = req.cookies.sid;
      if (typeof sid === 'string' && /^[a-f0-9]{64}$/.test(sid)) {
        const row = db.prepare('SELECT * FROM sessions WHERE id=? AND expires_at>?').get(hash(sid), Date.now());
        if (row) {
          req.session = row;
          Object.assign(res.locals, { user: { id: row.user_id, username: row.username, avatar: row.avatar }, csrf: row.csrf, isStaff: false, isPanel: false });
          const lvl = await levelOf(row.user_id);
          res.locals.isStaff = lvl === 'owner'; res.locals.isPanel = lvl !== 'none';
        }
      }
      next();
    } catch (e) { next(e); }
  }

  function requireLogin(req, res, next) {
    if (req.session) return next();
    res.redirect('/auth/login?next=' + encodeURIComponent(req.method === 'GET' ? req.originalUrl : '/'));
  }

  /** Re-vérifie les rôles Discord (sans cache) à CHAQUE requête du panel. */
  async function requireStaff(req, res, next) {
    try {
      if (!req.session) return res.redirect('/auth/login?next=' + encodeURIComponent(req.method === 'GET' ? req.originalUrl : '/admin'));
      if (!(await isOwnerStaff(req.session.user_id, true))) {
        await log('security', 'Accès panel refusé', { actor: req.session.user_id, details: `${req.method} ${req.originalUrl}` });
        return res.status(403).render('error', { status: 403, message: 'Accès réservé aux rôles OWNER et CO-OWNER.' });
      }
      next();
    } catch (e) { next(e); }
  }

  /** Panel staff Discord : OWNER/CO-OWNER (tout) ou membre du staff (permissions accordées). Rôles re-vérifiés à CHAQUE requête. */
  async function requirePanel(req, res, next) {
    try {
      if (!req.session) return res.redirect('/auth/login?next=' + encodeURIComponent(req.method === 'GET' ? req.originalUrl : '/staff'));
      const g = client.guilds.cache.get(config.discord.guildId);
      const member = g ? await g.members.fetch({ user: req.session.user_id, force: true }).catch(() => null) : null; // rôles réels, relus à chaque requête
      const lvl = !member ? 'none' : hasOwnerRole(member) ? 'owner' : isStaff(member) ? 'staff' : 'none';
      if (lvl === 'none') {
        await log('security', 'Accès panel staff refusé', { actor: req.session.user_id, details: `${req.method} ${req.originalUrl}` });
        return res.status(403).render('error', { status: 403, message: 'Accès réservé au staff VAYRON.' });
      }
      const perms = permsOfMember(member); // permissions = rôles staff configurés sur le site (+ ajustements individuels)
      req.panel = { id: req.session.user_id, name: req.session.username, isOwner: lvl === 'owner', perms, can: (p) => perms.has(p) };
      res.locals.can = req.panel.can; res.locals.panel = req.panel;
      next();
    } catch (e) { next(e); }
  }
  const needPerm = (...ps) => (req, res, next) => (ps.some((p) => req.panel.perms.has(p)) ? next()
    : res.status(403).render('error', { status: 403, message: 'Vous n’avez pas la permission nécessaire.' }));
  const ownerOnly = (req, res, next) => (req.panel.isOwner ? next() : res.status(403).render('error', { status: 403, message: 'Réservé aux OWNER / CO-OWNER.' }));

  function csrf(req, res, next) {
    if (req.method !== 'POST') return next();
    const t = (req.body && req.body._csrf) || req.get('x-csrf-token');
    const ok = req.session && typeof t === 'string' && t.length === req.session.csrf.length &&
      crypto.timingSafeEqual(Buffer.from(t), Buffer.from(req.session.csrf));
    if (!ok) return res.status(403).render('error', { status: 403, message: 'Session expirée ou requête invalide. Rechargez la page.' });
    next();
  }

  return { loadSession, requireLogin, requireStaff, requirePanel, needPerm, ownerOnly, levelOf, csrf, createSession, destroySession, isOwnerStaff, cookieOpts };
};
