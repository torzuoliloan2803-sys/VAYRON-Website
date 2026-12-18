
const express = require('express');
const rateLimit = require('express-rate-limit');
const { timingSafeEqual } = require('crypto');
const licenses = require('../../licenses');

module.exports = function desktopLicenseRoutes() {
  const router = express.Router();

  // Réception du JSON.
  router.use(express.json({ limit: '10kb', strict: true }));

  // Authentification obligatoire depuis le Worker Cloudflare.
  router.use((req, res, next) => {
    const expected = process.env.VAYRON_ORIGIN_SECRET;
    const received = req.get('X-Vayron-Origin-Secret') || '';

    if (!expected) {
      console.error('[DESKTOP LICENSE] Secret serveur manquant.');
      return res.status(503).json({
        ok: false,
        error: 'license_service_unavailable'
      });
    }

    const expectedBuffer = Buffer.from(expected, 'utf8');
    const receivedBuffer = Buffer.from(received, 'utf8');

    if (
      expectedBuffer.length !== receivedBuffer.length ||
      !timingSafeEqual(expectedBuffer, receivedBuffer)
    ) {
      return res.status(403).json({
        ok: false,
        error: 'unauthorized_origin'
      });
    }

    next();
  });

  const redeemLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      ok: false,
      error: 'license_rejected'
    }
  });

  router.post('/license/redeem', redeemLimiter, async (req, res) => {
    try {
      const key = String(req.body?.licenseKey || '').trim().toUpperCase();
      const hwid = String(req.body?.deviceHash || '').trim().toLowerCase();

      if (!licenses.validKey(key)) {
        return res.status(400).json({
          ok: false,
          error: 'invalid_key'
        });
      }

      if (!/^[0-9a-f]{64}$/.test(hwid)) {
        return res.status(400).json({
          ok: false,
          error: 'invalid_request'
        });
      }

      if (!licenses.enabled()) {
        return res.status(503).json({
          ok: false,
          error: 'license_service_unavailable'
        });
      }

      const result = await licenses.redeem(key, hwid);

      if (!result || typeof result.ok !== 'boolean') {
        return res.status(503).json({
          ok: false,
          error: 'license_service_unavailable'
        });
      }

      if (!result.ok) {
        return res.status(403).json({
          ok: false,
          error: result.error || 'license_rejected',
          expires_at: result.expires_at || null
        });
      }

      return res.status(200).json({
        ok: true,
        type: result.type,
        expires_at: result.expires_at || null,
        first_activation: result.first_activation === true,
        ticket_url: null
      });

    } catch (error) {
      console.error('[DESKTOP LICENSE]', error.message);

      return res.status(503).json({
        ok: false,
        error: 'license_service_unavailable'
      });
    }
  });

  return router;
};
