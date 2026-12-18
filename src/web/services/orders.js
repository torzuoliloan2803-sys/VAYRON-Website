const db = require('../../db');
const { log, getClient } = require('../../logger');
const config = require('../../config');
const payments = require('./payments');
const licenses = require('../../licenses');
const { grantBuyerRole } = require('../../roles');

const METHODS = { paypal: 'PayPal', paysafecard: 'paysafecard (via ticket)', bank: 'Virement bancaire' };
const fmt = (c, cur) => `${(c / 100).toFixed(2)} ${String(cur).toUpperCase()}`;

/** Génère (une seule fois) la clé de licence d'une commande payée et la stocke. Idempotent. */
async function ensureLicense(orderId) {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!o || o.payment_status !== 'paid' || o.license_type === 'none') return o?.license_key || null;
  if (o.license_key) return o.license_key;
  const lic = await licenses.createLicense({ type: o.license_type, discordId: o.user_id, orderId: o.id, productName: o.product_name });
  db.prepare("UPDATE orders SET license_key=?, delivery_status=CASE WHEN delivery_status='pending' THEN 'delivered' ELSE delivery_status END WHERE id=?").run(lic.key, o.id);
  await log('order', 'Clé de licence générée', { actor: o.user_id, details: `Commande \`${o.id}\` — ${licenses.TYPES[o.license_type]} — ${lic.key.slice(0, 10)}…` });
  return lic.key;
}

/** Valide une commande (idempotent) : livraison, rôle acheteur, clé de licence, message Discord. `by` = ID du staff si manuel. */
async function markPaid(orderId, { email = null, by = null } = {}) {
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(orderId);
  if (!o) return false;
  if (o.payment_status === 'paid') return true;
  const r = db.prepare(`UPDATE orders SET payment_status='paid', paid_at=?, email=COALESCE(?,email),
      delivery_status=CASE WHEN delivery_status='pending' AND license_type='none' THEN 'delivered' ELSE delivery_status END
      WHERE id=? AND payment_status<>'paid'`).run(Date.now(), email, orderId);
  if (!r.changes) return true;
  await log('order', by ? 'Paiement validé manuellement' : 'Paiement reçu', {
    actor: by || o.user_id,
    details: `Commande \`${o.id}\` (${o.reference})\nProduit : ${o.product_name}\nMéthode : ${METHODS[o.method] || o.method}\nMontant : ${fmt(o.amount_cents, o.currency)}${by ? `\nAcheteur : <@${o.user_id}>` : ''}`,
  });

  await grantBuyerRole(o.user_id);

  let key = null;
  if (o.license_type !== 'none') {
    try { key = await ensureLicense(o.id); }
    catch (e) { await log('security', 'Échec génération de clé (réessayable depuis le panel)', { actor: o.user_id, details: `Commande \`${o.id}\` : ${e.message}` }); }
  }

  const c = getClient();
  if (c) {
    const u = await c.users.fetch(o.user_id).catch(() => null);
    if (u) u.send(`✅ Merci pour votre achat de **${o.product_name}** !${key ? `\n🔑 Votre clé : \`${key}\`\n(Elle se lie au PC du premier appareil qui l'utilise.)` : ''}\nVotre commande : ${config.web.baseUrl}/order/${o.id}`).catch(() => {});
  }
  return true;
}

/** Interroge PayPal (source de vérité) et met la commande à jour. Sans effet pour les paiements manuels. */
async function settle(o) {
  if (o.payment_status === 'paid' || o.method !== 'paypal' || !o.provider_ref) return o.payment_status;
  const res = await payments.settlePayPal(o);
  if (res.state === 'paid') await markPaid(o.id, { email: res.email });
  else if (res.state === 'failed') db.prepare("UPDATE orders SET payment_status='failed' WHERE id=? AND payment_status='pending'").run(o.id);
  else if (res.state === 'mismatch') await log('security', 'Paiement incohérent (montant/devise/référence)', { details: `Commande \`${o.id}\` — ${o.method}` });
  return res.state;
}

module.exports = { markPaid, settle, ensureLicense, fmt, METHODS };
