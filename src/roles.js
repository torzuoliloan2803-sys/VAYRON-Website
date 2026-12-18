const config = require('./config');
const { log, getClient } = require('./logger');

/** Donne le rôle acheteur (BUYER_ROLE_ID). Si le membre n'est pas sur le serveur, il l'aura à son arrivée. */
async function grantBuyerRole(userId) {
  const c = getClient(), roleId = config.roles.buyer;
  if (!c || !roleId) return false;
  const g = c.guilds.cache.get(config.discord.guildId);
  if (!g) return false;
  const m = await g.members.fetch(userId).catch(() => null);
  if (!m) { await log('order', 'Rôle acheteur en attente (membre absent du serveur)', { actor: userId }); return false; }
  if (m.roles.cache.has(roleId)) return true;
  try {
    await m.roles.add(roleId, 'Achat validé');
    await log('order', 'Rôle acheteur attribué', { actor: userId, details: `<@&${roleId}>` });
    return true;
  } catch (e) {
    await log('security', 'Impossible d’attribuer le rôle acheteur (le rôle du bot est-il au-dessus ?)', { actor: userId, details: e.message });
    return false;
  }
}

async function revokeBuyerRole(userId) {
  const c = getClient(), roleId = config.roles.buyer;
  const g = c?.guilds.cache.get(config.discord.guildId);
  const m = g && (await g.members.fetch(userId).catch(() => null));
  if (m && roleId && m.roles.cache.has(roleId)) await m.roles.remove(roleId, 'Commande remboursée').catch(() => {});
}

module.exports = { grantBuyerRole, revokeBuyerRole };
