/** Absences du staff (module pur). Dates stockées en 'YYYY-MM-DD' (jours inclusifs, fuseau Europe/Paris). */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const todayParis = (now = Date.now()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(now); // YYYY-MM-DD
const STATE_LABEL = { absent: 'Absent', planned: 'Absence prévue', ended: 'Absence terminée', late: 'Retour en retard' };

function absenceState(a, today = todayParis()) {
  if (a.ended_at) return 'ended';
  if (today < a.start_date) return 'planned';
  if (today <= a.end_date) return 'absent';
  return 'late';
}

/** Dernier jour effectif d'une absence (si terminée plus tôt, c'est le jour de la clôture). */
const effectiveEnd = (a) => (a.ended_at ? [a.end_date, todayParis(a.ended_at)].sort()[0] : a.end_date);

function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5); }

function validateAbsenceInput({ start_date, end_date, reason = '', comment = '' }, today = todayParis()) {
  const e = [];
  if (!DATE_RE.test(start_date || '') || isNaN(Date.parse(start_date))) e.push('Date de début invalide.');
  if (!DATE_RE.test(end_date || '') || isNaN(Date.parse(end_date))) e.push('Date de fin invalide.');
  if (!e.length) {
    if (end_date < start_date) e.push('La date de fin doit être après la date de début.');
    if (end_date < today) e.push('La date de fin ne peut pas être dans le passé.');
    if (daysBetween(start_date, end_date) > 365) e.push('Durée maximale : 365 jours.');
  }
  if (String(reason).length > 200) e.push('Motif : 200 caractères maximum.');
  if (String(comment).length > 500) e.push('Commentaire : 500 caractères maximum.');
  return e;
}

/** Grille d'un mois : semaines (lundi→dimanche) de cellules { date, inMonth }. month = 'YYYY-MM'. */
function monthGrid(month) {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [];
  for (let i = -offset; cells.length % 7 !== 0 || i < days; i++) {
    const d = new Date(Date.UTC(y, m - 1, 1 + i));
    cells.push({ date: d.toISOString().slice(0, 10), inMonth: d.getUTCMonth() === m - 1 });
  }
  const weeks = []; for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

module.exports = { effectiveEnd, todayParis, absenceState, validateAbsenceInput, monthGrid, daysBetween, STATE_LABEL, DATE_RE };
