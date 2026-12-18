require('dotenv').config();

const need = (k) => {
  const v = (process.env[k] || '').trim();
  if (!v) { console.error(`❌ Variable d'environnement manquante : ${k} (voir .env.example)`); process.exit(1); }
  return v;
};
const opt = (k, d = '') => (process.env[k] || d).trim();
const list = (k) => opt(k).split(',').map((s) => s.trim()).filter(Boolean);
const path = require('path');
const baseUrl = opt('BASE_URL', 'http://node.waifly.com:27314').replace(/\/$/, '');

module.exports = {
  isProd: process.env.NODE_ENV === 'production',
  https: baseUrl.startsWith('https://'), // cookies « secure » uniquement si le site est servi en HTTPS
  discord: {
    token: need('DISCORD_TOKEN'),
    clientId: need('DISCORD_CLIENT_ID'),
    clientSecret: need('DISCORD_CLIENT_SECRET'),
    guildId: opt('GUILD_ID', '1576721053764292740'),
  },
  roles: {
    owner: opt('OWNER_ROLE_ID', '1576731519924314284'),
    coOwner: opt('COOWNER_ROLE_ID', '1576731801198526664'),
    staff: list('STAFF_ROLE_IDS'),
    buyer: opt('BUYER_ROLE_ID', '1576837085074165830'), // rôle donné à l'achat validé
  },
  dataDir: opt('DATA_DIR') || path.join(__dirname, '..', 'data'),
  supabase: { url: opt('SUPABASE_URL').replace(/\/$/, ''), serviceKey: opt('SUPABASE_SERVICE_KEY'), bucket: opt('SUPABASE_BUCKET', 'product-images') },
  staffChannelId: opt('STAFF_CHANNEL_ID'), // salon Discord des notifications d'absences (optionnel)
  app: { signingKey: opt('APP_SIGNING_PRIVATE_KEY'), oneTimeHours: parseInt(opt('ONE_TIME_HOURS', '24'), 10) || 24 },
  ticket: { channelId: opt('TICKET_CHANNEL_ID', '1576729627114741881'), categoryId: opt('TICKET_CATEGORY_ID') },
  logChannels: {
    default: opt('LOG_CHANNEL_ID'),
    moderation: opt('LOG_MODERATION_CHANNEL_ID'),
    ticket: opt('LOG_TICKET_CHANNEL_ID'),
    order: opt('LOG_ORDER_CHANNEL_ID'),
    panel: opt('LOG_PANEL_CHANNEL_ID'),
  },
  web: { port: parseInt(opt('PORT', '27314'), 10), baseUrl, redirectUri: `${baseUrl}/auth/callback`, sessionDays: 7 },
  shop: { currency: opt('CURRENCY', 'eur').toLowerCase(), inviteUrl: opt('DISCORD_INVITE_URL') },
  pay: {
    paypal: { clientId: opt('PAYPAL_CLIENT_ID'), secret: opt('PAYPAL_CLIENT_SECRET'), env: opt('PAYPAL_ENV', 'sandbox').toLowerCase() },
    paysafeTicket: opt('PAYSAFECARD_VIA_TICKET', 'true').toLowerCase() !== 'false',
    bank: { holder: opt('BANK_HOLDER'), iban: opt('BANK_IBAN'), bic: opt('BANK_BIC'), name: opt('BANK_NAME') },
  },

  // ---- Messages personnalisables des tickets ({user} = mention du membre) ----
  messages: {
    color: 0x2f6bff,
    panelTitle: '🎫 Support VAYRON',
    panelDescription:
      'Besoin d’aide, d’un achat ou d’une information ?\nChoisissez une catégorie ci-dessous : un salon privé sera créé pour vous.',
    panelFooter: 'VAYRON — Optimisation Windows',
    welcomeTitle: 'Ticket {category}',
    welcome: {
      support: 'Bonjour {user} 👋\nDécrivez votre problème (version de Windows, configuration, capture d’écran…). Un membre du staff vous répondra rapidement.',
      achat: 'Bonjour {user} 🛒\nPrécisez le produit concerné et votre numéro de commande si vous en avez un.',
      autre: 'Bonjour {user} 💬\nExpliquez votre demande, le staff reviendra vers vous.',
    },
  },
};
