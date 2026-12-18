const db = require('../../db');
/** Produits d'exemple (INDISPONIBLES par défaut) créés au premier lancement — à modifier depuis le panel. */
module.exports = function seed() {
  if (db.prepare('SELECT COUNT(*) n FROM products').get().n) return;
  const now = Date.now();
  const ins = db.prepare(`INSERT INTO products(slug,name,description,details,image,price_cents,category,available,delivery_type,delivery_content,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,0,'text','À configurer depuis le panel staff.',?,?)`);
  ins.run('pack-optimisation-windows-11', 'Pack Optimisation Windows 11', 'Débloquez les performances de votre PC : latence réduite, FPS en hausse, système allégé.',
    'Contenu :\n• Script d’optimisation système\n• Réglages réseau et latence\n• Nettoyage et débloat\n• Guide d’installation pas à pas\n\nCompatible Windows 10 / 11.', '', 1999, 'Optimisation', now, now);
  ins.run('pack-gaming-ultra', 'Pack Gaming Ultra', 'L’optimisation orientée jeu : FPS stables, input lag minimal.',
    'Contenu :\n• Profils GPU / CPU\n• Réglages Windows orientés gaming\n• Support Discord prioritaire', '', 2999, 'Gaming', now, now);
  ins.run('nettoyage-et-debloat', 'Nettoyage & Debloat', 'Supprimez le superflu et retrouvez un Windows rapide et propre.',
    'Contenu :\n• Outil de nettoyage\n• Liste des services à désactiver\n• Mode d’emploi', '', 999, 'Utilitaires', now, now);
};
