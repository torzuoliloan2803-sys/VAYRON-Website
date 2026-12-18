const { spawnSync } = require('child_process');

const result = spawnSync('sh', ['-c', 'printf EXEC_OK'], {
  encoding: 'utf8'
});

console.log('Exécution des commandes :', result.stdout?.trim());
console.log('Erreur :', result.error?.message || 'Aucune');
console.log('Code retour :', result.status);