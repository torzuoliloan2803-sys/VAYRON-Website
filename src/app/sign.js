/** Signatures Ed25519 (module pur). Le serveur signe, l'application vérifie avec la clé publique embarquée. */
const crypto = require('crypto');
const norm = (pem) => String(pem).replace(/\\n/g, '\n');

const sign = (privatePem, text) => crypto.sign(null, Buffer.from(text), crypto.createPrivateKey(norm(privatePem))).toString('base64');
const verify = (publicPem, text, sigB64) => {
  try { return crypto.verify(null, Buffer.from(text), crypto.createPublicKey(norm(publicPem)), Buffer.from(sigB64, 'base64')); } catch { return false; }
};
/** Enveloppe { payload: "<json>", signature } — l'application vérifie la chaîne exacte, sans canonicalisation. */
const signed = (privatePem, obj) => { const payload = JSON.stringify(obj); return { payload, signature: sign(privatePem, payload) }; };
const genKeypair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicPem: publicKey.export({ type: 'spki', format: 'pem' }), privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
};
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

module.exports = { sign, verify, signed, genKeypair, sha256 };
