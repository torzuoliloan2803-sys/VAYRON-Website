/**
 * Cœur de la modération — utilisé à la fois par les commandes slash du bot ET par le panel staff.
 * Garantit que toute sanction (quelle que soit son origine) est exécutée par le bot, enregistrée et historisée.
 */
const { PermissionFlagsBits: P } = require('discord.js');
const db = require('./db');
const config = require('./config');
const { log } = require('./logger');
const { code: genCode, formatDuration } = require('./utils');
const { TYPES } = require('./sanction-status');

const MAX_TEMPBAN = 365 * 864e5, MAX_TIMEOUT = 28 * 864e5, MIN = 60_000;

function addEvent(sanctionCode, action, actor, details = '') {
  db.prepare('INSERT INTO sanction_events(sanction_code,action,actor_id,details,created_at) VALUES(?,?,?,?,?)').run(sanctionCode, action, actor, String(details).slice(0, 1000), Date.now());
}

function record({ userId, username = null, moderatorId, moderatorName = null, type, reason, durationMs = null, source = 'discord' }) {
  const now = Date.now(), expires = durationMs ? now + durationMs : null;
  for (let n = 0; n < 5; n++) {
    const c = genCode();
    try {
      db.prepare(`INSERT INTO sanctions(code,user_id,username,moderator_id,moderator_name,type,reason,created_at,duration_ms,expires_at,active,source)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(c, userId, username, moderatorId, moderatorName, type, reason, now, durationMs, expires, type === 'tempban' ? 1 : 0, source);
      addEvent(c, 'created', moderatorId, `${type} (${source}) — ${reason}`);
      return c;
    } catch (e) { if (!String(e.message).includes('UNIQUE')) throw e; }
  }
  throw new Error('Impossible de générer un identifiant de sanction unique');
}

/** Lève des sanctions (marque « annulée », ne supprime JAMAIS). */
function revokeRows(rows, by, reason) {
  const up = db.prepare('UPDATE sanctions SET revoked_at=?, revoked_by=?, revoke_reason=?, active=0 WHERE id=? AND revoked_at IS NULL');
  let n = 0;
  for (const r of rows) if (up.run(Date.now(), by, reason, r.id).changes) { addEvent(r.code, 'revoked', by, reason); n++; }
  return n;
}

function logRequest(r) {
  db.prepare('INSERT INTO sanction_requests(source,staff_id,type,target_id,reason,duration_ms,status,error,sanction_code,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(r.source, r.staffId, r.type, r.targetId, r.reason ?? null, r.durationMs ?? null, r.status, r.error ?? null, r.code ?? null, Date.now());
}

function hierarchyError(guild, mod, target) {
  if (!target) return null;
  if (target.id === mod.id) return 'Vous ne pouvez pas vous sanctionner vous-même.';
  if (target.id === guild.ownerId) return 'Impossible de sanctionner le propriétaire du serveur.';
  if (guild.ownerId !== mod.id && target.roles.highest.comparePositionTo(mod.roles.highest) >= 0) return 'Ce membre a un rang supérieur ou égal au vôtre.';
  if (target.roles.highest.comparePositionTo(guild.members.me.roles.highest) >= 0) return 'Le rôle du bot est inférieur ou égal à celui de ce membre.';
  return null;
}

/**
 * Exécute réellement une sanction via le bot. Retourne { ok, code, user } ou { ok:false, error }.
 * Les permissions du STAFF (panel / commande) sont vérifiées par l'appelant ; ici : hiérarchie, droits du bot, validité.
 */
async function execute(client, { type, targetId, moderatorId, reason, durationMs = null, source = 'panel', purgeDays = 0 }) {
  const base = { source, staffId: moderatorId, type, targetId, reason, durationMs };
  const fail = (error) => { logRequest({ ...base, status: 'failed', error }); return { ok: false, error }; };

  if (!TYPES.includes(type)) return fail('Type de sanction inconnu.');
  if (!/^\d{15,22}$/.test(String(targetId || ''))) return fail('ID Discord invalide.');
  reason = String(reason || '').trim();
  if (!reason || reason.length > 500) return fail('Motif requis (500 caractères maximum).');
  if (type === 'tempban' && !(durationMs >= MIN && durationMs <= MAX_TEMPBAN)) return fail('Durée de tempban : 1 minute à 365 jours.');
  if (type === 'timeout' && !(durationMs >= MIN && durationMs <= MAX_TIMEOUT)) return fail('Durée de timeout : 1 minute à 28 jours.');

  const guild = client.guilds.cache.get(config.discord.guildId);
  if (!guild) return fail('Le bot n’est pas connecté au serveur.');
  const mod = await guild.members.fetch({ user: moderatorId, force: true }).catch(() => null);
  if (!mod) return fail('Modérateur introuvable sur le serveur.');
  const need = { ban: P.BanMembers, tempban: P.BanMembers, unban: P.BanMembers, kick: P.KickMembers, timeout: P.ModerateMembers, untimeout: P.ModerateMembers }[type];
  if (need && !guild.members.me.permissions.has(need)) return fail('Le bot n’a pas la permission Discord nécessaire pour cette action.');

  const user = await client.users.fetch(targetId).catch(() => null);
  if (!user) return fail('Utilisateur Discord introuvable.');
  const target = await guild.members.fetch(targetId).catch(() => null);
  if (['kick', 'timeout', 'untimeout'].includes(type) && !target) return fail('Ce membre n’est pas sur le serveur.');
  if (type !== 'unban') { const h = hierarchyError(guild, mod, target); if (h) return fail(h); }

  const dm = (t) => user.send(t).catch(() => {});
  const audit = `[${source}] ${mod.user.tag} : ${reason}`.slice(0, 500);
  try {
    if (type === 'ban' || type === 'tempban') {
      if (await guild.bans.fetch({ user: targetId, force: true }).catch(() => null)) return fail('Ce membre est déjà banni.');
      await dm(type === 'ban' ? `🔨 Vous avez été **banni** de **${guild.name}**.\nMotif : ${reason}` : `⏳ Vous avez été **banni temporairement** de **${guild.name}** (${formatDuration(durationMs)}).\nMotif : ${reason}`);
      await guild.members.ban(targetId, { reason: audit, deleteMessageSeconds: Math.min(7, Math.max(0, purgeDays | 0)) * 86400 });
    } else if (type === 'kick') {
      await dm(`👢 Vous avez été **expulsé** de **${guild.name}**.\nMotif : ${reason}`); await target.kick(audit);
    } else if (type === 'timeout') {
      await target.timeout(durationMs, audit); await dm(`🔇 Vous avez été **mis en sourdine** sur **${guild.name}** (${formatDuration(durationMs)}).\nMotif : ${reason}`);
    } else if (type === 'untimeout') {
      await target.timeout(null, audit);
    } else if (type === 'unban') {
      if (!(await guild.bans.fetch({ user: targetId, force: true }).catch(() => null))) return fail('Ce membre n’est pas banni.');
      await guild.members.unban(targetId, audit);
    } else if (type === 'warn') {
      const n = db.prepare("SELECT COUNT(*) n FROM sanctions WHERE user_id=? AND type='warn' AND revoked_at IS NULL").get(targetId).n + 1;
      await dm(`⚠️ Avertissement sur **${guild.name}** (n°${n}).\nMotif : ${reason}`);
    }
  } catch (e) { return fail(`Discord a refusé l’action : ${e.message}`); }

  const code = record({ userId: targetId, username: user.tag, moderatorId, moderatorName: mod.user.tag, type, reason, durationMs: ['tempban', 'timeout'].includes(type) ? durationMs : null, source });
  if (type === 'unban') revokeRows(db.prepare("SELECT * FROM sanctions WHERE user_id=? AND type IN ('ban','tempban') AND revoked_at IS NULL").all(targetId), moderatorId, `Unban : ${reason}`);
  if (type === 'untimeout') revokeRows(db.prepare("SELECT * FROM sanctions WHERE user_id=? AND type='timeout' AND revoked_at IS NULL AND expires_at>?").all(targetId, Date.now()), moderatorId, `Fin de timeout : ${reason}`);
  logRequest({ ...base, status: 'ok', code });
  await log('moderation', `${type} (${source})`, { actor: moderatorId, details: `Membre : <@${targetId}> (${user.tag})\nMotif : ${reason}${durationMs ? `\nDurée : ${formatDuration(durationMs)}` : ''}\nSanction : \`${code}\`` });
  return { ok: true, code, user, type };
}

/** Lève une sanction existante (ban/tempban → unban, timeout → fin de timeout, autres → annulation dans l'historique). */
async function revokeSanction(client, { code, moderatorId, reason, source = 'panel' }) {
  const s = db.prepare('SELECT * FROM sanctions WHERE code=?').get(code);
  if (!s) return { ok: false, error: 'Sanction introuvable.' };
  if (s.revoked_at) return { ok: false, error: 'Cette sanction est déjà levée.' };
  if (['unban', 'untimeout'].includes(s.type)) return { ok: false, error: 'Cette entrée est une levée de sanction.' };
  if (s.type === 'ban' || s.type === 'tempban') return execute(client, { type: 'unban', targetId: s.user_id, moderatorId, reason: reason || `Levée de ${s.code}`, source });
  if (s.type === 'timeout' && s.expires_at > Date.now()) return execute(client, { type: 'untimeout', targetId: s.user_id, moderatorId, reason: reason || `Levée de ${s.code}`, source });
  revokeRows([s], moderatorId, reason || 'Annulée depuis le panel');
  logRequest({ source, staffId: moderatorId, type: 'revoke', targetId: s.user_id, reason, status: 'ok', code });
  await log('moderation', `Sanction annulée (${source})`, { actor: moderatorId, details: `\`${code}\` ${s.type} — <@${s.user_id}>\nMotif d’annulation : ${reason || '—'}` });
  return { ok: true, code };
}

module.exports = { execute, revokeSanction, record, addEvent, revokeRows, hierarchyError, MAX_TEMPBAN, MAX_TIMEOUT };
