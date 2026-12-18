/** Comparaison de versions x.y.z (module pur). */
const parse = (v) => String(v).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
function cmp(a, b) { const x = parse(a), y = parse(b); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0 ? -1 : 1; } return 0; }
const valid = (v) => /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[a-z0-9.]+)?$/i.test(String(v));
module.exports = { cmp, valid };
