const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const config = require('../config');
const makeAuth = require('./auth');
const seed = require('./services/seed');
const appSeed = require('./services/appseed');
const { fmt, METHODS } = require('./services/orders');
const { uploadsDir } = require('./services/upload');
const { TYPES } = require('../licenses');

module.exports = function startWeb(client) {
  seed();
  appSeed();
  const app = express();
  const auth = makeAuth(client);

  app.disable('x-powered-by')
  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.locals.money = (c, cur = config.shop.currency) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: cur.toUpperCase() }).format(c / 100);
  app.locals.date = (ts) => (ts ? new Date(ts).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }) : '—');
  app.locals.avatar = (u) => (u && u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : 'https://cdn.discordapp.com/embed/avatars/0.png');
  app.locals.PAY = { pending: 'En attente', paid: 'Payé', failed: 'Échoué', expired: 'Expiré', refunded: 'Remboursé' };
  app.locals.DEL = { pending: 'En attente', delivered: 'Livré', cancelled: 'Annulé' };
  app.locals.fmt = fmt;
  app.locals.METHOD = METHODS;
  app.locals.LIC = TYPES;
  app.locals.inviteUrl = config.shop.inviteUrl;

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", 'https://fonts.googleapis.com'],
        fontSrc: ['https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'self'"], frameAncestors: ["'none'"],
      },
    },
    hsts: config.https,
  }));
  app.use(cookieParser());

  app.use('/uploads', express.static(uploadsDir, { maxAge: '7d' })); // images uploadées (si Supabase Storage n'est pas utilisé)
  app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(rateLimit({ windowMs: 60_000, limit: 200, standardHeaders: true, legacyHeaders: false }));
  app.use('/api/app', require('./routes/appapi')()); // API de l'application (jeton Bearer : ni session ni CSRF)
  app.use('/api/v1/desktop', require('./routes/desktop-license')());
  app.use(auth.loadSession);
  app.use(auth.csrf);

  app.use('/auth', require('./routes/auth')(auth));
  app.use('/app', require('./routes/applink')(auth));
  app.use('/staff', require('./routes/staff')(auth));
  app.use('/admin', auth.requireStaff, require('./routes/admin'));
  app.use('/', require('./routes/public')(auth));

  app.use((req, res) => res.status(404).render('error', { status: 404, message: 'Page introuvable.' }));
  app.use((err, req, res, next) => { // eslint-disable-line
    console.error('[web]', err);
    res.status(500).render('error', { status: 500, message: 'Erreur interne du serveur.' });
  });

  app.listen(config.web.port, () => console.log(`🌐 Site VAYRON : ${config.web.baseUrl} (port ${config.web.port})`));
};
