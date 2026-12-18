const crypto = require('crypto');
const config = require('../../config');

const cur = () => config.shop.currency.toUpperCase();
const PP = () => (config.pay.paypal.env === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

/** Modes de paiement activés (selon les variables .env renseignées). */
function availableMethods() {
  const m = [];
  if (config.pay.paypal.clientId && config.pay.paypal.secret) m.push('paypal');
  if (config.pay.paysafeTicket) m.push('paysafecard'); // manuel : via ticket Discord
  if (config.pay.bank.iban && config.pay.bank.holder) m.push('bank');
  return m;
}

/* ============================ PayPal (Orders API v2) ============================ */
let ppTok = { v: null, exp: 0 };
async function ppToken() {
  if (ppTok.v && ppTok.exp > Date.now() + 60_000) return ppTok.v;
  const auth = Buffer.from(`${config.pay.paypal.clientId}:${config.pay.paypal.secret}`).toString('base64');
  const r = await fetch(`${PP()}/v1/oauth2/token`, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
  if (!r.ok) throw new Error(`PayPal auth ${r.status}`);
  const j = await r.json();
  ppTok = { v: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return ppTok.v;
}
async function ppCall(path, method, body, requestId) {
  const r = await fetch(PP() + path, {
    method,
    headers: { Authorization: `Bearer ${await ppToken()}`, 'Content-Type': 'application/json', ...(requestId ? { 'PayPal-Request-Id': requestId } : {}) },
    body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`PayPal ${r.status} ${j.name || ''} ${j.message || ''}`.trim());
  return j;
}

async function createPayPal(o) {
  const base = config.web.baseUrl;
  const j = await ppCall('/v2/checkout/orders', 'POST', {
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: o.id, custom_id: o.id, description: o.product_name.slice(0, 120), amount: { currency_code: cur(), value: (o.amount_cents / 100).toFixed(2) } }],
    payment_source: { paypal: { experience_context: { brand_name: 'VAYRON', user_action: 'PAY_NOW', shipping_preference: 'NO_SHIPPING', return_url: `${base}/pay/paypal/return`, cancel_url: `${base}/order/${o.id}` } } },
  }, o.id);
  const link = (j.links || []).find((l) => ['payer-action', 'approve'].includes(l.rel));
  if (!link) throw new Error('PayPal : lien de paiement absent');
  return { id: j.id, url: link.href };
}

/** Capture (si approuvée) puis vérifie montant / devise / référence. -> { state: paid|pending|failed|mismatch, email } */
async function settlePayPal(o) {
  let j = await ppCall(`/v2/checkout/orders/${o.provider_ref}`, 'GET');
  if (j.status === 'APPROVED') j = await ppCall(`/v2/checkout/orders/${o.provider_ref}/capture`, 'POST', {}, `cap-${o.id}`);
  if (j.status === 'VOIDED') return { state: 'failed' };
  if (j.status !== 'COMPLETED') return { state: 'pending' };
  const pu = j.purchase_units?.[0], cap = pu?.payments?.captures?.[0];
  if (!cap || cap.status !== 'COMPLETED') return { state: 'pending' };
  const ok = pu.custom_id === o.id && cap.amount.currency_code === cur() && Math.round(parseFloat(cap.amount.value) * 100) === o.amount_cents;
  return ok ? { state: 'paid', email: j.payer?.email_address || null } : { state: 'mismatch' };
}

module.exports = { availableMethods, createPayPal, settlePayPal };
