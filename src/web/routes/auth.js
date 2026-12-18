const crypto = require('crypto');
const express = require('express');
const config = require('../../config');
const db = require('../../db');
const { log } = require('../../logger');

module.exports = (auth) => {
  const r = express.Router();
  const short = { ...auth.cookieOpts, maxAge: 10 * 60_000 };

  r.get('/login', (req, res) => {
    const state = crypto.randomBytes(16).toString('hex');
    res.cookie('oauth_state', state, short);
    const next = String(req.query.next || '');
    if (/^\/(?![\/\\])/.test(next)) res.cookie('oauth_next', next, short); // redirection interne uniquement
    res.redirect('https://discord.com/oauth2/authorize?' + new URLSearchParams({
      client_id: config.discord.clientId, redirect_uri: config.web.redirectUri, response_type: 'code',
      scope: 'identify', state, prompt: 'none',
    }));
  });

  r.get('/callback', async (req, res, next) => {
    try {
      const { code, state } = req.query;
      const fail = (m) => res.status(400).render('error', { status: 400, message: m });
      if (!code || typeof state !== 'string' || state !== req.cookies.oauth_state) return fail('Connexion invalide ou expirée. Réessayez.');
      res.clearCookie('oauth_state', auth.cookieOpts);

      const tok = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: config.discord.clientId, client_secret: config.discord.clientSecret, grant_type: 'authorization_code', code: String(code), redirect_uri: config.web.redirectUri }),
      });
      if (!tok.ok) return fail('Discord a refusé la connexion.');
      const { access_token } = await tok.json();
      const meRes = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${access_token}` } });
      if (!meRes.ok) return fail('Impossible de récupérer votre profil Discord.');
      const me = await meRes.json();
      const username = me.global_name || me.username;

      const now = Date.now();
      db.prepare(`INSERT INTO users(id,username,avatar,first_login,last_login) VALUES(?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET username=excluded.username, avatar=excluded.avatar, last_login=excluded.last_login`).run(me.id, username, me.avatar, now, now);
      auth.createSession(res, { id: me.id, username, avatar: me.avatar });

      const nxt = req.cookies.oauth_next;
      res.clearCookie('oauth_next', auth.cookieOpts);
      res.redirect(typeof nxt === 'string' && /^\/(?![\/\\])/.test(nxt) ? nxt : '/');
    } catch (e) { next(e); }
  });

  r.post('/logout', (req, res) => { auth.destroySession(req, res); res.redirect('/'); });
  return r;
};
