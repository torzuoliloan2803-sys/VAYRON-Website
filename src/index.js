const config = require('./config');
require('./db');
const { createBot } = require('./bot');
const startWeb = require('./web/server');

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));

const client = createBot();
startWeb(client);
client.login(config.discord.token).catch((e) => { console.error('❌ Connexion Discord impossible :', e.message); process.exit(1); });
