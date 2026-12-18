// Génère la paire de clés Ed25519 qui signe les contenus distribués à l'application.
//   node scripts/gen-keys.js
// → mettez APP_SIGNING_PRIVATE_KEY dans le .env du SERVEUR (secret) et embarquez la clé publique dans l'application.
const { genKeypair } = require('../src/app/sign');
const { publicPem, privatePem } = genKeypair();
console.log('# ---- À COLLER DANS .env (SECRET — ne jamais partager ni mettre dans l\'application) ----');
console.log(`APP_SIGNING_PRIVATE_KEY="${privatePem.trim().replace(/\n/g, '\\n')}"`);
console.log('\n# ---- CLÉ PUBLIQUE (à embarquer dans l\'application ; publique, sans danger) ----');
console.log(publicPem);
