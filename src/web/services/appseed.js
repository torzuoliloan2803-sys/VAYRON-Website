const db = require('../../db');
const catalog = require('../../app/seed-catalog');
const { validateOptimization } = require('../../app/validate');

/** Ajoute au démarrage les entrées du catalogue initial qui n'existent pas encore (ne remplace JAMAIS une entrée modifiée depuis le panel). */
module.exports = function appSeed() {
  const has = db.prepare('SELECT 1 FROM app_optimizations WHERE id=?'), ins = db.prepare('INSERT INTO app_optimizations(id,data,enabled,updated_at) VALUES(?,?,1,?)');
  for (const o of catalog) {
    const errs = validateOptimization(o);
    if (errs.length) { console.error(`[catalogue] ${o.id} ignoré : ${errs.join('; ')}`); continue; }
    if (!has.get(o.id)) ins.run(o.id, JSON.stringify(o), Date.now());
  }
  if (!db.prepare('SELECT COUNT(*) n FROM app_games').get().n) {
    const base = 'gaming.game-mode,gaming.disable-game-dvr,gaming.gamebar-startup-panel-off';
    const note = 'Nom de processus à vérifier sur votre machine. Profil de base (aucun réglage propre au jeu) à compléter depuis le panel.';
    const g = db.prepare('INSERT INTO app_games(slug,name,processes,optimization_ids,notes,enabled,updated_at) VALUES(?,?,?,?,?,1,?)');
    [['fortnite', 'Fortnite', 'FortniteClient-Win64-Shipping.exe', 'GameConfig fourni par VAYRON (voir page GameConfig).'],
     ['valorant', 'Valorant', 'VALORANT-Win64-Shipping.exe'], ['cs2', 'Counter-Strike 2', 'cs2.exe'], ['gta-v', 'GTA V', 'GTA5.exe'], ['fivem', 'FiveM', 'FiveM.exe'],
     ['roblox', 'Roblox', 'RobloxPlayerBeta.exe'], ['apex', 'Apex Legends', 'r5apex.exe'], ['rocket-league', 'Rocket League', 'RocketLeague.exe'],
     ['league-of-legends', 'League of Legends', 'League of Legends.exe'], ['overwatch-2', 'Overwatch 2', 'Overwatch.exe'], ['rainbow-six', 'Rainbow Six Siege', 'RainbowSix.exe'],
     ['ets2', 'Euro Truck Simulator 2', 'eurotrucks2.exe'], ['pubg', 'PUBG', 'TslGame.exe'], ['beamng', 'BeamNG.drive', 'BeamNG.drive.x64.exe'],
     ['minecraft', 'Minecraft (Java)', 'javaw.exe', 'javaw.exe est partagé avec d’autres programmes Java : détection par ligne de commande à prévoir côté application.'],
    ].forEach(([slug, name, proc, n]) => g.run(slug, name, proc, base, n || note, Date.now()));
  }
};
