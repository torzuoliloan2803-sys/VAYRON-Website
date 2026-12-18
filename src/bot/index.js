const { Client, GatewayIntentBits, REST, Routes, Events, MessageFlags } = require('discord.js');
const config = require('../config');
const { setClient, log } = require('../logger');
const moderation = require('./commands/moderation');
const messages = require('./commands/messages');
const tickets = require('./tickets');
const giveaway = require('./giveaway');
const utility = require('./commands/utility');
const games = require('./commands/games');
const keys = require('./commands/keys');
const db = require('../db');
const { grantBuyerRole } = require('../roles');
const { startScheduler } = require('./scheduler');

function createBot() {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,     // privilégié : à activer dans le portail développeur
      GatewayIntentBits.GuildModeration,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,   // privilégié : nécessaire pour les transcripts
    ],
  });

  const commands = new Map();
  for (const c of [...moderation.commands, ...messages.commands, ...tickets.commands, ...giveaway.commands, ...utility.commands, ...games.commands, ...keys.commands]) commands.set(c.data.name, c);

  client.once(Events.ClientReady, async () => {
    setClient(client);
    try {
      const rest = new REST().setToken(config.discord.token);
      await rest.put(Routes.applicationGuildCommands(config.discord.clientId, config.discord.guildId), {
        body: [...commands.values()].map((c) => c.data.toJSON()),
      });
      console.log(`✅ Bot connecté : ${client.user.tag} — ${commands.size} commandes enregistrées`);
    } catch (e) { console.error('❌ Enregistrement des commandes :', e); }
    startScheduler(client);
    await log('security', 'Bot démarré', { details: client.user.tag });
  });

  client.on(Events.InteractionCreate, async (i) => {
    try {
      if (i.guildId !== config.discord.guildId) return;
      if (i.isChatInputCommand()) {
        const cmd = commands.get(i.commandName);
        if (cmd) await cmd.execute(i);
      } else if (i.isButton()) {
        const ns = i.customId.split(':')[0];
        if (ns === 'ticket') await tickets.handleButton(i);
        else if (ns === 'clearall') await messages.handleButton(i);
        else if (ns === 'giveaway') await giveaway.handleButton(i);
        else if (ns === 'ttt') await games.handleTtt(i);
        else if (ns === 'pfc') await games.handlePfc(i);
      } else if (i.isModalSubmit()) {
        if (i.customId.startsWith('annonce:')) await utility.handleModal(i);
      }
    } catch (e) {
      console.error('[interaction]', e);
      const payload = { content: '❌ Une erreur est survenue.', flags: MessageFlags.Ephemeral };
      try { (i.replied || i.deferred) ? await i.followUp(payload) : await i.reply(payload); } catch {}
    }
  });

  // Un acheteur qui rejoint le serveur après son achat reçoit son rôle
  client.on(Events.GuildMemberAdd, (m) => {
    if (m.guild.id === config.discord.guildId && db.prepare("SELECT 1 FROM orders WHERE user_id=? AND payment_status='paid' LIMIT 1").get(m.id)) grantBuyerRole(m.id);
  });

  client.on('error', (e) => console.error('[client]', e));
  return client;
}

module.exports = { createBot };
