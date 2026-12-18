/** Page où l'utilisateur autorise l'application VAYRON OPTIMIZER avec son compte Discord (déjà connecté sur le site). */
const express = require('express');
const db = require('../../db');
const { log } = require('../../logger');

module.exports = (auth) => {
  const r = express.Router();
  const CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/;
  const find = (code) => (CODE.test(code || '') ? db.prepare("SELECT * FROM app_device_codes WHERE user_code=? AND status='pending' AND expires_at>?").get(code, Date.now()) : null);

  r.get('/link', auth.requireLogin, (req, res) => {
    const row = find(String(req.query.code || '').toUpperCase());
    res.render('app-link', { title: 'Connecter l’application', code: row ? row.user_code : null, done: false });
  });
  r.post('/link', auth.requireLogin, async (req, res) => {
    const code = String(req.body.code || '').toUpperCase(), row = find(code);
    if (!row) return res.render('app-link', { title: 'Connecter l’application', code: null, done: false });
    if (req.body.action === 'deny') db.prepare("UPDATE app_device_codes SET status='denied' WHERE user_code=?").run(code);
    else {
      db.prepare("UPDATE app_device_codes SET status='approved', user_id=?, username=?, avatar=? WHERE user_code=?").run(req.session.user_id, req.session.username, req.session.avatar ?? null, code);
      await log('panel', 'Application autorisée', { actor: req.session.user_id, details: `Code ${code}` });
    }
    res.render('app-link', { title: 'Connecter l’application', code: null, done: req.body.action !== 'deny', denied: req.body.action === 'deny' });
  });
  return r;
};
