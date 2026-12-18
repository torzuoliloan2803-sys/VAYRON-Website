const crypto = require('crypto');
const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const config = require('../../config');

const EPH = MessageFlags.Ephemeral;
const pickOf = (a) => a[crypto.randomInt(a.length)];

/* ---------- Pierre-feuille-ciseaux (contre le bot) ---------- */
const PFC = { pierre: '🪨', feuille: '📄', ciseaux: '✂️' };
const BEATS = { pierre: 'ciseaux', feuille: 'pierre', ciseaux: 'feuille' };

/* ---------- Morpion ---------- */
const games = new Map(); // id -> { board, players:[X,O], turn }
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const winner = (b) => { for (const [x, y, z] of LINES) if (b[x] && b[x] === b[y] && b[x] === b[z]) return b[x]; return null; };
function grid(g, over) {
  return [0, 1, 2].map((r) => new ActionRowBuilder().addComponents([0, 1, 2].map((c) => {
    const k = r * 3 + c, v = g.board[k];
    return new ButtonBuilder().setCustomId(`ttt:${g.id}:${k}`).setLabel(v || '\u200b')
      .setStyle(v === 'X' ? ButtonStyle.Danger : v === 'O' ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(over || !!v);
  })));
}

const BALLS = ['Oui, sans aucun doute.', 'Probablement.', 'C’est certain.', 'Les signes disent oui.', 'Demande plus tard.', 'Je ne peux pas le dire maintenant.',
  'Ne compte pas dessus.', 'Ma réponse est non.', 'Très improbable.', 'Les perspectives ne sont pas bonnes.'];

const commands = [
  { data: new SlashCommandBuilder().setName('pileouface').setDescription('Lancer une pièce'),
    async execute(i) { await i.reply(`🪙 ${i.user} lance la pièce… **${pickOf(['Pile', 'Face'])}** !`); } },
  { data: new SlashCommandBuilder().setName('de').setDescription('Lancer un dé')
      .addIntegerOption((o) => o.setName('faces').setDescription('Nombre de faces (défaut 6)').setMinValue(2).setMaxValue(1000)),
    async execute(i) { const f = i.options.getInteger('faces') || 6; await i.reply(`🎲 ${i.user} lance un d${f} : **${crypto.randomInt(f) + 1}**`); } },
  { data: new SlashCommandBuilder().setName('8ball').setDescription('Posez une question à la boule magique')
      .addStringOption((o) => o.setName('question').setDescription('Votre question').setRequired(true).setMaxLength(200)),
    async execute(i) {
      await i.reply({ embeds: [new EmbedBuilder().setColor(config.messages.color).setTitle('🎱 Boule magique')
        .addFields({ name: 'Question', value: i.options.getString('question') }, { name: 'Réponse', value: pickOf(BALLS) })] });
    } },
  { data: new SlashCommandBuilder().setName('pfc').setDescription('Pierre-feuille-ciseaux contre le bot'),
    async execute(i) {
      const row = new ActionRowBuilder().addComponents(Object.entries(PFC).map(([k, e]) => new ButtonBuilder().setCustomId(`pfc:${i.user.id}:${k}`).setLabel(k).setEmoji(e).setStyle(ButtonStyle.Primary)));
      await i.reply({ content: `${i.user}, faites votre choix !`, components: [row], allowedMentions: { users: [i.user.id] } });
    } },
  { data: new SlashCommandBuilder().setName('morpion').setDescription('Défier un membre au morpion').setDMPermission(false)
      .addUserOption((o) => o.setName('adversaire').setDescription('Votre adversaire').setRequired(true)),
    async execute(i) {
      const opp = i.options.getUser('adversaire');
      if (opp.bot || opp.id === i.user.id) return i.reply({ content: '❌ Choisissez un autre membre (ni vous, ni un bot).', flags: EPH });
      const g = { id: crypto.randomBytes(4).toString('hex'), board: Array(9).fill(null), players: [i.user.id, opp.id], turn: 0 };
      games.set(g.id, g); setTimeout(() => games.delete(g.id), 15 * 60_000).unref();
      await i.reply({ content: `❌ <@${g.players[0]}> vs ⭕ <@${g.players[1]}> — au tour de <@${g.players[0]}>`, components: grid(g, false), allowedMentions: { users: g.players } });
    } },
];

async function handlePfc(i) {
  const [, owner, choice] = i.customId.split(':');
  if (i.user.id !== owner) return i.reply({ content: '❌ Ce n’est pas votre partie. Lancez `/pfc`.', flags: EPH });
  if (!PFC[choice]) return;
  const bot = pickOf(Object.keys(PFC));
  const res = choice === bot ? '🤝 Égalité !' : BEATS[choice] === bot ? '🏆 Vous gagnez !' : '😈 Le bot gagne !';
  await i.update({ content: `${i.user} ${PFC[choice]} **vs** ${PFC[bot]} le bot\n**${res}**`, components: [], allowedMentions: { users: [] } });
}

async function handleTtt(i) {
  const [, id, k] = i.customId.split(':');
  const g = games.get(id);
  if (!g) return i.update({ content: '⌛ Partie expirée.', components: [] });
  if (i.user.id !== g.players[g.turn]) return i.reply({ content: g.players.includes(i.user.id) ? '⏳ Ce n’est pas votre tour.' : '❌ Vous ne participez pas à cette partie.', flags: EPH });
  const idx = Number(k);
  if (g.board[idx]) return i.deferUpdate();
  g.board[idx] = g.turn === 0 ? 'X' : 'O';
  const w = winner(g.board), full = g.board.every(Boolean);
  if (w || full) {
    games.delete(id);
    return i.update({ content: w ? `🏆 <@${g.players[g.turn]}> remporte la partie !` : '🤝 Égalité !', components: grid(g, true), allowedMentions: { users: [] } });
  }
  g.turn = 1 - g.turn;
  await i.update({ content: `❌ <@${g.players[0]}> vs ⭕ <@${g.players[1]}> — au tour de <@${g.players[g.turn]}>`, components: grid(g, false), allowedMentions: { users: [] } });
}

module.exports = { commands, handlePfc, handleTtt };
