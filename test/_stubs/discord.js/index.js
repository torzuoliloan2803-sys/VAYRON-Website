// Stub minimal de discord.js, UNIQUEMENT pour exécuter les tests sans installer les dépendances.
class EmbedBuilder { setColor() { return this; } setTitle() { return this; } setDescription() { return this; } addFields() { return this; } setTimestamp() { return this; } }
module.exports = { EmbedBuilder, PermissionFlagsBits: { BanMembers: 1n, KickMembers: 2n, ModerateMembers: 4n } };
