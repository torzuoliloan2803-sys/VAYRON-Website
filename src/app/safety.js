/**
 * Règles de sécurité des optimisations — module PUR (sans dépendance), partagé par le serveur et le client.
 * Principe : le catalogue ne contient QUE des actions déclaratives (registre, service, powercfg).
 * Aucune commande libre : même si le backend était compromis, il ne pourrait pas exécuter de code sur les PC.
 */
const ALLOWED_HIVES = ['HKCU', 'HKLM'];
const ALLOWED_REG_TYPES = ['REG_DWORD', 'REG_SZ'];

// Chemins de registre interdits : sécurité Windows et composants critiques.
const DENIED_REG = [
  /windows defender/i, /securityhealth/i, /windefend/i, /\\sense(\\|$)/i, /smartscreen/i, /firewall/i, /mpssvc/i,
  /\\control\\lsa(\\|$)/i, /credentialguard|deviceguard|hypervisorenforced|\\scenarios\\/i, /securebootstate|\\secureboot/i,
  /\\tpm(\\|$)/i, /\\wscsvc/i, /windows security/i, /bitlocker|\\fve(\\|$)/i, /\\winlogon/i, /\\eventlog/i,
  /\\services\\(rpcss|dcomlaunch|bfe|wuauserv|trustedinstaller|cryptsvc)/i,
];

// Services qu'on ne touche jamais.
const DENIED_SERVICES = new Set([
  'windefend', 'wdnissvc', 'sense', 'securityhealthservice', 'wscsvc', 'mpssvc', 'bfe', 'eventlog', 'rpcss', 'dcomlaunch', 'rpceptmapper',
  'wuauserv', 'trustedinstaller', 'cryptsvc', 'lsm', 'samss', 'lanmanserver', 'lanmanworkstation', 'dhcp', 'dnscache', 'nlasvc', 'winmgmt',
  'plugplay', 'power', 'profsvc', 'schedule', 'sens', 'vss', 'wdboot', 'wdfilter', 'wininit', 'themes', 'audiosrv', 'audioendpointbuilder',
]);

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SCHEMES = ['ultimate', 'high', 'balanced'];

function validateAction(a, path = 'action') {
  const err = [];
  if (!a || typeof a !== 'object') return [`${path}: invalide`];
  switch (a.type) {
    case 'registry': {
      if (!ALLOWED_HIVES.includes(a.hive)) err.push(`${path}: ruche non autorisée`);
      if (typeof a.path !== 'string' || !a.path.length || a.path.length > 300 || /[\0\r\n]/.test(a.path) || a.path.startsWith('\\')) err.push(`${path}: chemin invalide`);
      else if (DENIED_REG.some((r) => r.test(a.path))) err.push(`${path}: chemin protégé (sécurité / composant critique)`);
      if (typeof a.name !== 'string' || !a.name.length || a.name.length > 100 || /[\0\r\n\\]/.test(a.name)) err.push(`${path}: nom de valeur invalide`);
      if (!ALLOWED_REG_TYPES.includes(a.valueType)) err.push(`${path}: type de valeur non autorisé`);
      else if (a.valueType === 'REG_DWORD' && !(Number.isInteger(a.value) && a.value >= 0 && a.value <= 4294967295)) err.push(`${path}: DWORD hors limites`);
      else if (a.valueType === 'REG_SZ' && (typeof a.value !== 'string' || a.value.length > 200 || /[\0\r\n]/.test(a.value))) err.push(`${path}: chaîne invalide`);
      break;
    }
    case 'service': {
      if (typeof a.name !== 'string' || !/^[A-Za-z0-9_.-]{2,60}$/.test(a.name)) err.push(`${path}: nom de service invalide`);
      else if (DENIED_SERVICES.has(a.name.toLowerCase())) err.push(`${path}: service protégé`);
      if (!['disabled', 'manual', 'automatic'].includes(a.startup)) err.push(`${path}: démarrage invalide`);
      if (a.stop !== undefined && typeof a.stop !== 'boolean') err.push(`${path}: stop invalide`);
      break;
    }
    case 'powercfg': {
      if (a.op === 'activate-scheme') { if (!SCHEMES.includes(a.scheme)) err.push(`${path}: plan inconnu`); }
      else if (a.op === 'setacvalue' || a.op === 'setdcvalue') {
        if (!GUID.test(a.subgroup || '') || !GUID.test(a.setting || '')) err.push(`${path}: GUID invalide`);
        if (!(Number.isInteger(a.value) && a.value >= 0 && a.value <= 4294967295)) err.push(`${path}: valeur invalide`);
      } else if (a.op === 'hibernate') { if (!['on', 'off'].includes(a.value)) err.push(`${path}: valeur invalide`); }
      else err.push(`${path}: opération powercfg non autorisée`);
      break;
    }
    default: err.push(`${path}: type d'action non autorisé`);
  }
  return err;
}

function validateActions(actions) {
  if (!Array.isArray(actions) || !actions.length || actions.length > 12) return ['actions: 1 à 12 actions requises'];
  return actions.flatMap((a, i) => validateAction(a, `actions[${i}]`));
}

module.exports = { ALLOWED_HIVES, ALLOWED_REG_TYPES, DENIED_REG, DENIED_SERVICES, validateAction, validateActions };
