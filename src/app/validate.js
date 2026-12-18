const { validateActions } = require('./safety');

const CATEGORIES = ['Windows 10', 'Windows 11', 'CPU', 'GPU', 'NVIDIA', 'AMD', 'Intel', 'RAM', 'SSD', 'HDD', 'NVMe', 'BIOS', 'Services', 'Réseau', 'Gaming',
  'Input lag', 'Latence', 'Audio', 'USB', 'Démarrage', 'Debloat', 'Maintenance', 'Nettoyage', 'Énergie', 'Confidentialité', 'Sécurité', 'Explorateur Windows', 'Interface', 'Diagnostic'];
const LEVELS = ['recommended', 'advanced', 'expert'];
const RISKS = ['low', 'medium', 'high'];
const EVIDENCE = ['documented', 'community']; // documenté par l'éditeur du système / réglage communautaire à effet variable
const HARDWARE = ['any', 'system-ssd', 'laptop', 'desktop', 'gpu'];

/** Valide une entrée du catalogue (côté serveur ET à réception dans l'application). Retourne la liste des erreurs. */
function validateOptimization(o) {
  const e = [];
  if (!o || typeof o !== 'object') return ['entrée invalide'];
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(o.id || '')) e.push('id invalide (a-z, 0-9, . _ -, 3-64 caractères)');
  if (typeof o.name !== 'string' || o.name.length < 3 || o.name.length > 120) e.push('nom: 3 à 120 caractères');
  if (typeof o.description !== 'string' || o.description.length < 10 || o.description.length > 1200) e.push('description: 10 à 1200 caractères');
  if (!CATEGORIES.includes(o.category)) e.push('catégorie inconnue');
  if (typeof o.goal !== 'string' || !o.goal.length || o.goal.length > 200) e.push('objectif requis (≤ 200)');
  if (!LEVELS.includes(o.level)) e.push('niveau invalide');
  if (!RISKS.includes(o.risk)) e.push('risque invalide');
  if (!EVIDENCE.includes(o.evidence)) e.push('evidence invalide (documented | community)');
  if (!Array.isArray(o.windows) || !o.windows.length || o.windows.some((w) => !['10', '11'].includes(w))) e.push('windows: ["10"], ["11"] ou ["10","11"]');
  if (!HARDWARE.includes(o.hardware || 'any')) e.push('matériel invalide');
  if (typeof o.impact !== 'string' || !o.impact.length || o.impact.length > 200) e.push('impact requis (texte honnête, ≤ 200)');
  if (typeof o.reboot !== 'boolean') e.push('reboot: booléen requis');
  e.push(...validateActions(o.actions));
  return e;
}

module.exports = { CATEGORIES, LEVELS, RISKS, EVIDENCE, HARDWARE, validateOptimization };
