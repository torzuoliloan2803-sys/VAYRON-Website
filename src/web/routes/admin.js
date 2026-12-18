const express = require('express');
const db = require('../../db');
const config = require('../../config');
const { log } = require('../../logger');
const multer = require('multer');
const { markPaid, ensureLicense } = require('../services/orders');
const { saveImage } = require('../services/upload');
const licenses = require('../../licenses');
const { revokeBuyerRole } = require('../../roles');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } });

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const actor = (req) => req.session.user_id;
const nav = (active) => ({ active, layout: 'admin' });

const slugify = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'produit';
function uniqueSlug(name, exceptId = 0) {
  const base = slugify(name); let s = base, n = 2;
  while (db.prepare('SELECT 1 FROM products WHERE slug=? AND id<>?').get(s, exceptId)) s = `${base}-${n++}`;
  return s;
}
function parseProduct(b) {
  const errs = [];
  const name = String(b.name || '').trim().slice(0, 100);
  if (!name) errs.push('Le nom est obligatoire.');
  const price = Math.round(parseFloat(String(b.price || '').replace(',', '.')) * 100);
  if (!Number.isFinite(price) || price < 50) errs.push('Prix invalide (minimum 0,50).');
  const image = String(b.image || '').trim();
  if (image && !/^(https:\/\/\S+|\/uploads\/[0-9a-f-]{36}\.(png|jpg|webp|gif))$/.test(image)) errs.push('Image invalide : envoyez un fichier ou utilisez une URL https://');
  const license_type = ['none', 'one_time', 'week', 'month', 'lifetime'].includes(b.license_type) ? b.license_type : 'none';
  const delivery_type = b.delivery_type === 'text' ? 'text' : 'link';
  const delivery_content = String(b.delivery_content || '').trim().slice(0, 5000);
  if (delivery_type === 'link' && delivery_content && !/^https?:\/\/\S+$/.test(delivery_content)) errs.push('Le lien de livraison doit être une URL http(s).');
  return {
    errs,
    v: {
      name, price_cents: price, image, delivery_type, delivery_content, license_type,
      description: String(b.description || '').trim().slice(0, 500),
      details: String(b.details || '').trim().slice(0, 5000),
      category: String(b.category || '').trim().slice(0, 40) || 'Optimisation',
      available: b.available === 'on' ? 1 : 0,
    },
  };
}
const eur = (c) => (c / 100).toFixed(2);

/* ---------- Dashboard ---------- */
r.get('/', (req, res) => {
  log('panel', 'Accès au dashboard', { actor: actor(req) });
  const tot = db.prepare("SELECT COUNT(*) c, COALESCE(SUM(amount_cents),0) s FROM orders WHERE payment_status='paid'").get();
  const month = db.prepare("SELECT COUNT(*) c, COALESCE(SUM(amount_cents),0) s FROM orders WHERE payment_status='paid' AND paid_at>?").get(Date.now() - 30 * 864e5);
  const products = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(available),0) a FROM products').get();
  const pending = db.prepare("SELECT COUNT(*) n FROM orders WHERE payment_status='pending' AND method IN ('bank','paysafecard')").get().n;
  const customers = db.prepare("SELECT COUNT(DISTINCT user_id) n FROM orders WHERE payment_status='paid'").get().n;
  const latest = db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 10').all();
  const top = db.prepare("SELECT product_name, COUNT(*) c, SUM(amount_cents) s FROM orders WHERE payment_status='paid' GROUP BY product_name ORDER BY c DESC LIMIT 5").all();
  const rows = db.prepare("SELECT strftime('%Y-%m-%d', paid_at/1000, 'unixepoch') d, SUM(amount_cents) s FROM orders WHERE payment_status='paid' AND paid_at>? GROUP BY d").all(Date.now() - 14 * 864e5);
  const map = Object.fromEntries(rows.map((x) => [x.d, x.s]));
  const days = Array.from({ length: 14 }, (_, k) => { const d = new Date(Date.now() - (13 - k) * 864e5).toISOString().slice(0, 10); return { d: d.slice(5), s: map[d] || 0 }; });
  res.render('admin/dashboard', { ...nav('dash'), title: 'Dashboard', tot, month, products, pending, customers, latest, top, days, max: Math.max(1, ...days.map((x) => x.s)) });
});

/* ---------- Upload d'image (depuis le PC) ---------- */
r.post('/upload', (req, res) => {
  upload.single('image')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Image trop lourde (4 Mo maximum)' : 'Envoi invalide' });
    if (!req.file) return res.status(400).json({ error: 'Aucun fichier reçu' });
    try {
      const url = await saveImage(req.file.buffer);
      await log('product', 'Image envoyée', { actor: actor(req), details: url });
      res.json({ url });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
});

/* ---------- Produits ---------- */
r.get('/products', (req, res) => {
  res.render('admin/products', { ...nav('products'), title: 'Produits', products: db.prepare('SELECT * FROM products ORDER BY created_at DESC').all() });
});
r.get('/products/new', (req, res) => res.render('admin/product-form', { ...nav('products'), title: 'Nouveau produit', p: { available: 1, delivery_type: 'link', price_cents: 0 }, isNew: true, errs: [] }));
r.get('/products/:id/edit', (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!p) return res.status(404).render('error', { status: 404, message: 'Produit introuvable.' });
  res.render('admin/product-form', { ...nav('products'), title: 'Modifier le produit', p, isNew: false, errs: [] });
});

r.post('/products', wrap(async (req, res) => {
  const { errs, v } = parseProduct(req.body);
  if (errs.length) return res.status(400).render('admin/product-form', { ...nav('products'), title: 'Nouveau produit', p: { ...v, price_cents: v.price_cents || 0 }, isNew: true, errs });
  const now = Date.now();
  const info = db.prepare(`INSERT INTO products(slug,name,description,details,image,price_cents,category,available,delivery_type,delivery_content,license_type,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(uniqueSlug(v.name), v.name, v.description, v.details, v.image, v.price_cents, v.category, v.available, v.delivery_type, v.delivery_content, v.license_type, now, now);
  await log('product', 'Produit créé', { actor: actor(req), details: `#${info.lastInsertRowid} ${v.name} — ${eur(v.price_cents)} ${config.shop.currency.toUpperCase()}` });
  res.flash('✅ Produit créé.'); res.redirect('/admin/products');
}));

r.post('/products/:id', wrap(async (req, res) => {
  const old = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!old) return res.status(404).render('error', { status: 404, message: 'Produit introuvable.' });
  const { errs, v } = parseProduct(req.body);
  if (errs.length) return res.status(400).render('admin/product-form', { ...nav('products'), title: 'Modifier le produit', p: { ...old, ...v }, isNew: false, errs });
  db.prepare(`UPDATE products SET name=?,description=?,details=?,image=?,price_cents=?,category=?,available=?,delivery_type=?,delivery_content=?,license_type=?,updated_at=? WHERE id=?`)
    .run(v.name, v.description, v.details, v.image, v.price_cents, v.category, v.available, v.delivery_type, v.delivery_content, v.license_type, Date.now(), old.id);
  const ch = [];
  if (old.name !== v.name) ch.push(`nom : « ${old.name} » → « ${v.name} »`);
  if (old.price_cents !== v.price_cents) ch.push(`prix : ${eur(old.price_cents)} → ${eur(v.price_cents)}`);
  if (old.available !== v.available) ch.push(`vente : ${old.available ? 'active' : 'désactivée'} → ${v.available ? 'active' : 'désactivée'}`);
  for (const k of ['description', 'details', 'image', 'category']) if (old[k] !== v[k]) ch.push(`${k} modifié`);
  if (old.license_type !== v.license_type) ch.push(`licence : ${old.license_type} → ${v.license_type}`);
  if (old.delivery_type !== v.delivery_type || old.delivery_content !== v.delivery_content) ch.push('livraison modifiée');
  await log('product', 'Produit modifié', { actor: actor(req), details: `#${old.id} ${old.name}\n${ch.join('\n') || 'aucun changement'}` });
  res.flash('✅ Produit mis à jour.'); res.redirect('/admin/products');
}));

r.post('/products/:id/toggle', wrap(async (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (!p) return res.redirect('/admin/products');
  const a = p.available ? 0 : 1;
  db.prepare('UPDATE products SET available=?, updated_at=? WHERE id=?').run(a, Date.now(), p.id);
  await log('product', a ? 'Vente activée' : 'Vente désactivée', { actor: actor(req), details: `#${p.id} ${p.name}` });
  res.redirect('/admin/products');
}));

r.post('/products/:id/delete', wrap(async (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  if (p) {
    db.prepare('DELETE FROM products WHERE id=?').run(p.id);
    await log('product', 'Produit supprimé', { actor: actor(req), details: `#${p.id} ${p.name} (${eur(p.price_cents)})` });
    res.flash('🗑️ Produit supprimé.');
  }
  res.redirect('/admin/products');
}));

/* ---------- Commandes ---------- */
r.get('/orders', (req, res) => {
  const st = ['pending', 'paid', 'failed', 'expired', 'refunded'].includes(req.query.status) ? req.query.status : '';
  const orders = st ? db.prepare('SELECT * FROM orders WHERE payment_status=? ORDER BY created_at DESC LIMIT 300').all(st)
    : db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 300').all();
  res.render('admin/orders', { ...nav('orders'), title: 'Commandes', orders, st });
});

r.post('/orders/:id/delivery', wrap(async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
  const s = req.body.status;
  if (!o || !['pending', 'delivered', 'cancelled'].includes(s)) return res.redirect('/admin/orders');
  if (s === 'delivered' && o.payment_status !== 'paid') { res.flash('❌ Impossible de livrer une commande non payée.'); return res.redirect('/admin/orders'); }
  db.prepare('UPDATE orders SET delivery_status=? WHERE id=?').run(s, o.id);
  await log('order', 'Statut de livraison modifié', { actor: actor(req), details: `Commande \`${o.id}\` : ${o.delivery_status} → ${s}` });
  res.redirect('/admin/orders');
}));

r.post('/orders/:id/validate', wrap(async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
  if (o && o.payment_status !== 'paid' && o.payment_status !== 'refunded') {
    await markPaid(o.id, { by: actor(req) });
    res.flash(`✅ Paiement validé — ${o.product_name} livré à ${o.username}.`);
  }
  res.redirect('/admin/orders');
}));

r.post('/orders/:id/reject', wrap(async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
  if (o && o.payment_status === 'pending') {
    db.prepare("UPDATE orders SET payment_status='failed', delivery_status='cancelled' WHERE id=?").run(o.id);
    await log('order', 'Paiement rejeté', { actor: actor(req), details: `Commande \`${o.id}\` (${o.reference}) — ${o.product_name}` });
    res.flash('Commande rejetée.');
  }
  res.redirect('/admin/orders');
}));

r.post('/orders/:id/license', wrap(async (req, res) => {
  try { const k = await ensureLicense(req.params.id); res.flash(k ? '🔑 Clé générée.' : 'Aucune clé à générer.'); }
  catch (e) { res.flash('❌ ' + e.message); }
  res.redirect('/admin/orders');
}));

r.post('/orders/:id/refunded', wrap(async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
  if (o && o.payment_status === 'paid') {
    db.prepare("UPDATE orders SET payment_status='refunded', delivery_status='cancelled' WHERE id=?").run(o.id);
    await log('order', 'Commande marquée remboursée', { actor: actor(req), details: `Commande \`${o.id}\` — ${o.product_name} (le remboursement réel se fait côté PayPal / banque / paysafecard)` });
    if (o.license_key) { try { await licenses.revokeLicense(o.license_key); } catch (e) { console.error('[revoke]', e.message); } }
    if (!db.prepare("SELECT 1 FROM orders WHERE user_id=? AND payment_status='paid' LIMIT 1").get(o.user_id)) await revokeBuyerRole(o.user_id);
    res.flash('Commande marquée remboursée (effectuez le remboursement réel côté PayPal / banque / paysafecard).');
  }
  res.redirect('/admin/orders');
}));

/* ---------- Acheteurs & logs ---------- */
r.get('/customers', (req, res) => {
  const customers = db.prepare(`SELECT user_id, MAX(username) username, COUNT(*) orders,
      SUM(CASE WHEN payment_status='paid' THEN 1 ELSE 0 END) paid_orders,
      SUM(CASE WHEN payment_status='paid' THEN amount_cents ELSE 0 END) spent, MAX(created_at) last
    FROM orders GROUP BY user_id ORDER BY spent DESC, last DESC LIMIT 300`).all();
  res.render('admin/customers', { ...nav('customers'), title: 'Acheteurs', customers });
});

r.get('/logs', (req, res) => {
  const cats = ['moderation', 'ticket', 'order', 'panel', 'product', 'security', 'contact'];
  const cat = cats.includes(req.query.cat) ? req.query.cat : '';
  const logs = cat ? db.prepare('SELECT * FROM logs WHERE category=? ORDER BY id DESC LIMIT 300').all(cat)
    : db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT 300').all();
  res.render('admin/logs', { ...nav('logs'), title: 'Logs', logs, cats, cat });
});

r.use('/app', require('./adminapp'));

module.exports = r;
