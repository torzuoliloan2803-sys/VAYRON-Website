const crypto = require('crypto');
const config = require('./config');

const TYPES = { none: 'Aucune', one_time: 'Usage unique', week: '1 semaine', month: '1 mois', lifetime: 'À vie' };
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 caractères, sans I/O/0/1 ambigus
const KEY_RE = /^VAYR-[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/;

const enabled = () => !!(config.supabase.url && config.supabase.serviceKey);
const normalize = (k) => String(k || '').trim().toUpperCase();
const validKey = (k) => KEY_RE.test(normalize(k));

/** VAYR-XXXXX-XXXXX-XXXXX-XXXXX : 20 caractères aléatoires (100 bits), générés avec crypto. */
function genKey() {
  const g = () => Array.from(crypto.randomBytes(5), (b) => ALPHABET[b % 32]).join('');
  return `VAYR-${g()}-${g()}-${g()}-${g()}`;
}

async function sb(path, { method = 'GET', body, prefer } = {}) {
  if (!enabled()) throw new Error('Supabase non configuré (SUPABASE_URL / SUPABASE_SERVICE_KEY)');
  const k = config.supabase.serviceKey;
  const r = await fetch(`${config.supabase.url}/rest/v1/${path}`, {
    method,
    // Nouvelles clés sb_secret_… : à envoyer UNIQUEMENT dans « apikey » (ce ne sont pas des JWT). Anciennes clés service_role : aussi en Bearer.
    headers: { apikey: k, ...(k.startsWith('sb_') ? {} : { Authorization: `Bearer ${k}` }), 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

/** Crée une clé (idempotent par order_id : une commande = une seule clé). */
async function createLicense({ type, discordId = null, orderId = null, productName = null, note = null }) {
  if (!TYPES[type] || type === 'none') throw new Error('Type de licence invalide');
  if (orderId) {
    const ex = await sb(`licenses?order_id=eq.${encodeURIComponent(orderId)}&select=*`);
    if (ex.length) return ex[0];
  }
  for (let n = 0; n < 3; n++) {
    try {
      const [row] = await sb('licenses', { method: 'POST', prefer: 'return=representation',
        body: { key: genKey(), type, discord_id: discordId, order_id: orderId, product_name: productName, note } });
      return row;
    } catch (e) {
      if (!/23505|duplicate/i.test(e.message)) throw e;
      if (orderId) { const ex = await sb(`licenses?order_id=eq.${encodeURIComponent(orderId)}&select=*`); if (ex.length) return ex[0]; }
    }
  }
  throw new Error('Génération de clé impossible');
}

async function getLicense(key) {
  if (!validKey(key)) return null;
  const r = await sb(`licenses?key=eq.${encodeURIComponent(normalize(key))}&select=*`);
  return r[0] || null;
}
async function patch(key, body) {
  if (!validKey(key)) return null;
  const r = await sb(`licenses?key=eq.${encodeURIComponent(normalize(key))}`, { method: 'PATCH', prefer: 'return=representation', body });
  return r[0] || null;
}
const resetHwid = (key) => patch(key, { hwid: null });
const revokeLicense = (key) => patch(key, { status: 'revoked' });
const restoreLicense = (key) => patch(key, { status: 'active' });

const redeem = (key, hwid) => sb('rpc/redeem_license', { method: 'POST', body: { p_key: normalize(key), p_hwid: hwid } });
const claimOwner = (key, discordId) => patch(key, { discord_id: discordId });
const setStatus = (key, status) => patch(key, { status });
async function list({ q = '', limit = 100 } = {}) {
  let path = `licenses?select=*&order=created_at.desc&limit=${Math.min(300, limit)}`;
  if (/^\d{15,22}$/.test(q)) path += `&discord_id=eq.${q}`;
  else if (/^[A-Za-z0-9-]{3,40}$/.test(q)) path += `&key=ilike.*${q.toUpperCase()}*`;
  return sb(path);
}
/** Prolonge une licence semaine/mois déjà activée de N jours (à partir de la fin actuelle, ou de maintenant si expirée). */
async function renew(key, days) {
  const l = await getLicense(key);
  if (!l) return null;
  if (!['week', 'month'].includes(l.type)) throw new Error('Renouvellement possible uniquement pour les clés 1 semaine / 1 mois.');
  if (!l.activated_at) throw new Error('Clé pas encore activée : la durée démarre à la première activation.');
  const base = Math.max(Date.now(), l.expires_at ? Date.parse(l.expires_at) : 0);
  return patch(key, { expires_at: new Date(base + days * 864e5).toISOString(), status: 'active' });
}

module.exports = { redeem, claimOwner, setStatus, list, renew, TYPES, enabled, validKey, normalize, createLicense, getLicense, resetHwid, revokeLicense, restoreLicense };
