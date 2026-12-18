const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../../config');

const dir = path.join(config.dataDir, 'uploads');
fs.mkdirSync(dir, { recursive: true });

/** Détecte le vrai format via les octets d'en-tête (on ne fait pas confiance au nom/type du fichier). SVG refusé (risque XSS). */
function sniff(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return { ext: 'png', mime: 'image/png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (b.toString('ascii', 0, 3) === 'GIF') return { ext: 'gif', mime: 'image/gif' };
  return null;
}

/** Envoie l'image vers Supabase Storage (bucket public) si configuré, sinon sur le disque (data/uploads). Retourne l'URL. */
async function saveImage(buf) {
  const t = sniff(buf);
  if (!t) throw new Error('Format non supporté (PNG, JPG, WEBP ou GIF uniquement)');
  const name = `${crypto.randomUUID()}.${t.ext}`;
  const { url, serviceKey, bucket } = config.supabase;
  if (url && serviceKey) {
    const r = await fetch(`${url}/storage/v1/object/${bucket}/${name}`, {
      method: 'POST', headers: { apikey: serviceKey, ...(serviceKey.startsWith('sb_') ? {} : { Authorization: `Bearer ${serviceKey}` }), 'Content-Type': t.mime, 'x-upsert': 'false' }, body: buf,
    });
    if (!r.ok) throw new Error(`Stockage Supabase refusé (${r.status}) — le bucket "${bucket}" existe-t-il ? (voir supabase/schema.sql)`);
    return `${url}/storage/v1/object/public/${bucket}/${name}`;
  }
  fs.writeFileSync(path.join(dir, name), buf);
  return `/uploads/${name}`;
}

module.exports = { saveImage, uploadsDir: dir };
