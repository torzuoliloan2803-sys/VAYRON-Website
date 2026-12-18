/** Évaluation d'une licence (module pur). `lic` = ligne Supabase. Retourne { ok, error, until } — `until` = fin de validité (ms) ou null. */
function evalLicense(lic, hwid, { now = Date.now(), oneTimeHours = 24 } = {}) {
  if (!lic) return { ok: false, error: 'invalid_key' };
  if (lic.status !== 'active') return { ok: false, error: lic.status === 'suspended' ? 'suspended' : 'revoked' };
  if (!lic.hwid || lic.hwid !== hwid) return { ok: false, error: 'hwid_mismatch' };
  let until = null;
  if (lic.type === 'week' || lic.type === 'month') until = lic.expires_at ? Date.parse(lic.expires_at) : null;
  else if (lic.type === 'one_time') until = lic.activated_at ? Date.parse(lic.activated_at) + oneTimeHours * 3600e3 : null;
  if ((lic.type !== 'lifetime') && until === null) return { ok: false, error: 'not_activated' };
  if (until !== null && until <= now) return { ok: false, error: 'expired', until };
  return { ok: true, until };
}

/** Jeton de licence signé : valable 24 h, avec période de grâce de 7 jours hors-ligne — jamais au-delà de la fin de licence. */
function buildLicensePayload({ lic, uid, hwid, until, now = Date.now(), validHours = 24, graceDays = 7 }) {
  const cap = (t) => (until === null ? t : Math.min(t, until));
  return { v: 1, uid, hwid, type: lic.type, license_until: until, issued_at: now, valid_until: cap(now + validHours * 3600e3), grace_until: cap(now + graceDays * 864e5) };
}

module.exports = { evalLicense, buildLicensePayload };
