// Vérifie la syntaxe JavaScript des templates EJS (sans exécuter) : node scripts/check-views.js
const fs = require('fs'), path = require('path');
let bad = 0, n = 0;
(function walk(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) { walk(p); continue; }
    if (!p.endsWith('.ejs')) continue;
    n++;
    const src = fs.readFileSync(p, 'utf8');
    let body = '';
    src.replace(/<%([=_-]?)([\s\S]*?)-?%>/g, (m, t, code) => { body += t ? `__o(${code});\n` : `${code}\n`; return m; });
    try { new Function('__o', `with({}){${body}}`); } catch (e) { bad++; console.error('✗', p, e.message); }
  }
})(path.join(__dirname, '..', 'src', 'web', 'views'));
console.log(`${n} templates vérifiés, ${bad} erreur(s)`); process.exit(bad ? 1 : 0);
