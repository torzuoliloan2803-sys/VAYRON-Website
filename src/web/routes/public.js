const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const config = require('../../config');
const db = require('../../db');
const { log, getClient } = require('../../logger');
const { openFromWeb } = require('../../bot/tickets');
const payments = require('../services/payments');
const { settle, ensureLicense } = require('../services/orders');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const UUID = /^[0-9a-f-]{36}$/;

module.exports = (auth) => {
  const r = express.Router();
  const payLimit = rateLimit({ windowMs: 60_000, limit: 8, standardHeaders: true, legacyHeaders: false });
  const contactLimit = rateLimit({ windowMs: 10 * 60_000, limit: 3, standardHeaders: true, legacyHeaders: false });

  r.get('/', (req, res) => {
    const featured = db.prepare('SELECT * FROM products WHERE available=1 ORDER BY created_at DESC LIMIT 3').all();
    const stats = db.prepare("SELECT COUNT(*) n FROM orders WHERE payment_status='paid'").get();
    res.render('home', { featured, sales: stats.n });
  });

  r.get('/shop', (req, res) => {
    const cats = db.prepare('SELECT DISTINCT category FROM products ORDER BY category').all().map((c) => c.category);
    const cat = typeof req.query.cat === 'string' && cats.includes(req.query.cat) ? req.query.cat : '';
    const products = cat
      ? db.prepare('SELECT * FROM products WHERE category=? ORDER BY available DESC, created_at DESC').all(cat)
      : db.prepare('SELECT * FROM products ORDER BY available DESC, created_at DESC').all();
    res.render('shop', { products, cats, cat, title: 'Boutique' });
  });

  r.get('/product/:slug', (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE slug=?').get(req.params.slug);
    if (!p) return res.status(404).render('error', { status: 404, message: 'Produit introuvable.' });
    res.render('product', { p, title: p.name });
  });

  r.get('/faq', (req, res) => res.render('faq', { title: 'FAQ' }));
  r.get('/contact', (req, res) => {
    const t = String(req.query.t || '');
    const ticketUrl = /^\d{15,22}$/.test(t) ? `https://discord.com/channels/${config.discord.guildId}/${t}` : null; // lien vers le ticket qui vient d'être ouvert
    res.render('contact', { title: 'Contact / Support', ticketUrl, existing: req.query.e === '1' });
  });

  // Le message du formulaire ouvre un ticket Discord au nom du compte connecté (ou s'ajoute à son ticket ouvert).
  r.post('/contact', auth.requireLogin, contactLimit, wrap(async (req, res) => {
    const subject = String(req.body.subject || '').trim().slice(0, 100);
    const message = String(req.body.message || '').trim().slice(0, 1500);
    if (subject.length < 3 || message.length < 10) { res.flash('Sujet (3 caractères min) et message (10 caractères min) requis.'); return res.redirect('/contact'); }
    const out = await openFromWeb(getClient(), req.session.user_id, { subject, message });
    if (!out.ok) {
      res.flash({
        not_in_guild: `❌ Vous devez d’abord rejoindre notre serveur Discord pour ouvrir un ticket${config.shop.inviteUrl ? ' : ' + config.shop.inviteUrl : '.'}`,
        bot_offline: '❌ Le bot est momentanément indisponible. Réessayez dans un instant.',
      }[out.error] || '❌ Impossible d’ouvrir le ticket pour le moment. Réessayez plus tard.');
      return res.redirect('/contact');
    }
    await log('contact', `Message du site : ${subject}`, { actor: req.session.user_id, details: `Salon : <#${out.channelId}>${out.existing ? ' (ticket existant)' : ''}` });
    res.redirect(`/contact?t=${out.channelId}${out.existing ? '&e=1' : ''}`);
  }));

  /* ---------- Commande / paiement ---------- */
  r.get('/checkout/:slug', auth.requireLogin, (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE slug=?').get(req.params.slug);
    if (!p || !p.available) return res.status(404).render('error', { status: 404, message: 'Produit indisponible.' });
    res.render('checkout', { p, title: 'Commande', methods: payments.availableMethods() });
  });

  r.post('/checkout/:slug', auth.requireLogin, payLimit, wrap(async (req, res) => {
    const p = db.prepare('SELECT * FROM products WHERE slug=? AND available=1').get(req.params.slug);
    if (!p) return res.status(404).render('error', { status: 404, message: 'Produit indisponible.' });
    const method = String(req.body.method || '');
    if (!payments.availableMethods().includes(method)) { res.flash('❌ Choisissez un mode de paiement disponible.'); return res.redirect('/checkout/' + p.slug); }

    const id = crypto.randomUUID();
    const reference = 'VAY-' + crypto.randomBytes(3).toString('hex').toUpperCase();
    db.prepare(`INSERT INTO orders(id,user_id,username,product_id,product_name,amount_cents,currency,method,reference,license_type,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, req.session.user_id, req.session.username, p.id, p.name, p.price_cents, config.shop.currency, method, reference, p.license_type, Date.now()); // prix lu en base
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
    await log('order', `Commande créée (${method})`, { actor: o.user_id, details: `Commande \`${id}\` — réf. ${reference}\nProduit : ${p.name}` });

    if (method === 'bank' || method === 'paysafecard') return res.redirect(`/order/${id}`); // paiements manuels : instructions + validation par le staff

    try {
      const pay = await payments.createPayPal(o);
      db.prepare('UPDATE orders SET provider_ref=? WHERE id=?').run(pay.id, id);
      return res.redirect(303, pay.url);
    } catch (e) {
      console.error('[checkout]', e.message);
      db.prepare("UPDATE orders SET payment_status='failed' WHERE id=?").run(id);
      await log('security', 'Échec création paiement', { actor: o.user_id, details: `${method} : ${e.message}` });
      return res.status(502).render('error', { status: 502, message: 'Ce mode de paiement est momentanément indisponible. Essayez un autre mode ou ouvrez un ticket.' });
    }
  }));

  // Retour PayPal : ?token=<id commande PayPal>
  r.get('/pay/paypal/return', auth.requireLogin, wrap(async (req, res) => {
    const o = db.prepare("SELECT * FROM orders WHERE provider_ref=? AND method='paypal' AND user_id=?").get(String(req.query.token || ''), req.session.user_id);
    if (!o) return res.status(404).render('error', { status: 404, message: 'Commande introuvable.' });
    try { await settle(o); } catch (e) { console.error('[paypal return]', e.message); }
    res.redirect(`/order/${o.id}?paid=1`);
  }));

  /* ---------- Confirmation ---------- */
  r.get('/order/:id', auth.requireLogin, wrap(async (req, res) => {
    if (!UUID.test(req.params.id)) return res.status(404).render('error', { status: 404, message: 'Commande introuvable.' });
    let o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
    if (!o || (o.user_id !== req.session.user_id && !(await auth.isOwnerStaff(req.session.user_id, true))))
      return res.status(404).render('error', { status: 404, message: 'Commande introuvable.' });
    if (o.payment_status === 'pending' && o.provider_ref) { // filet de sécurité si la notification est en retard
      try { await settle(o); } catch {}
      o = db.prepare('SELECT * FROM orders WHERE id=?').get(o.id);
    }
    if (o.payment_status === 'paid' && o.license_type !== 'none' && !o.license_key) { // réessaie la génération si Supabase avait échoué
      try { await ensureLicense(o.id); } catch (e) { console.error('[license]', e.message); }
      o = db.prepare('SELECT * FROM orders WHERE id=?').get(o.id);
    }
    const product = o.product_id ? db.prepare('SELECT delivery_type,delivery_content FROM products WHERE id=?').get(o.product_id) : null;
    const canDeliver = o.payment_status === 'paid' && o.delivery_status === 'delivered';
    res.render('order', { o, delivery: canDeliver ? product : null, bank: config.pay.bank, title: 'Commande', justPaid: req.query.paid === '1' });
  }));

  r.get('/orders', auth.requireLogin, (req, res) => {
    const orders = db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(req.session.user_id);
    res.render('orders', { orders, title: 'Mes commandes' });
  });

  return r;
};
