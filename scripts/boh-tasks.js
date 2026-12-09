// Back-of-house tasks for the dough team (shape) and bake/freeze/pack (bfp).
//
// Edit this list to add, remove, or move a task. Delete a row Drew does not
// want, or set enabled: false. Weekdays are 0 Sunday through 6 Saturday.
// A number array is the same days for every team on the task. An object
// gives each team its own days.
//
// cadence is informational. A task with no weekdays shows every day.
// when: 'during' sits with the day's work. when: 'closing' is "before you leave"
// and moves to the top of the list from CLOSING_SURFACE_HOUR (Denver) onward.
//
// suggested: true means Drew has not signed off yet. They still show, so the
// crew can try them. Two ideas are intentionally not in this list: logging
// walk-in and freezer temps, and checking pest traps. There is no process yet.
//
// Completions are not stored here. The production page appends boh_task rows
// to /dangpretz/production, the same log as the batch steppers.

export const CLOSING_SURFACE_HOUR = 14;

export const BOH_TASKS = [
  {
    id: 'cleanup-area',
    en: 'Clean up the work area',
    es: 'Limpia el área de trabajo',
    teams: ['shape', 'bfp'],
    when: 'during',
  },
  {
    id: 'wipe-surfaces',
    en: 'Wipe down all surfaces',
    es: 'Limpia todas las superficies',
    teams: ['shape', 'bfp'],
    when: 'during',
  },
  {
    id: 'sweep-floors',
    en: 'Sweep the floors',
    es: 'Barre los pisos',
    teams: ['shape', 'bfp'],
    when: 'during',
  },
  {
    id: 'wash-dishes',
    en: 'Wash the dishes you used and put them in the dish drying area',
    es: 'Lava los trastes que usaste y ponlos en el área de secado',
    teams: ['shape', 'bfp'],
    when: 'during',
  },
  {
    id: 'fridge-product',
    en: 'Put any product you used back in the fridge, labeled with the date it was opened',
    es: 'Regresa al refri lo que usaste, con la fecha en que se abrió',
    teams: ['shape', 'bfp'],
    when: 'during',
  },
  {
    id: 'trash-recycling',
    suggested: true,
    en: 'Take out the trash and recycling, and replace the liners',
    es: 'Saca la basura y el reciclaje, y pon bolsas nuevas',
    teams: ['shape', 'bfp'],
    when: 'during',
  },
  {
    id: 'sanitize-sinks',
    suggested: true,
    en: 'Sanitize the handwash and prep sinks, and restock soap and paper towels',
    es: 'Sanitiza los lavamanos y el fregadero de prep, y repón jabón y toallas',
    teams: ['shape', 'bfp'],
    when: 'during',
  },
  {
    id: 'mop-floors',
    en: 'Mop the kitchen floors',
    es: 'Trapea los pisos de la cocina',
    teams: ['shape', 'bfp'],
    when: 'closing',
    // Most dough staff are in on Tuesday (Marvin's full dough day).
    // BFP mop is Saturday, when Marvin is on bake.
    weekdays: { shape: [2], bfp: [6] },
  },
  {
    id: 'pull-tables',
    en: 'Pull out the tables and sweep underneath',
    es: 'Saca las mesas y barre debajo de ellas',
    teams: ['shape', 'bfp'],
    when: 'closing',
    weekdays: { shape: [3], bfp: [4] },
  },
  {
    id: 'roll-fridges',
    en: 'Roll out the refrigerators and mop behind them',
    es: 'Saca los refrigeradores y trapea detrás de ellos',
    teams: ['bfp'],
    when: 'closing',
    weekdays: [4],
  },
  {
    id: 'organize-ingredients',
    en: 'Organize the dry goods and the fridge, and throw away anything expired',
    es: 'Organiza los ingredientes secos y del refri, y tira lo vencido',
    teams: ['shape', 'bfp'],
    when: 'closing',
    weekdays: { shape: [3], bfp: [4] },
  },
  {
    id: 'clean-bathrooms',
    en: 'Clean the bathrooms thoroughly',
    es: 'Limpia los baños a fondo',
    teams: ['shape', 'bfp'],
    when: 'closing',
    // One team each, so the bathrooms are done twice a week.
    weekdays: { shape: [4], bfp: [3] },
  },
  {
    id: 'clean-line',
    en: 'Clean the line machine and change the line',
    es: 'Limpia la máquina de la línea y cambia la línea',
    teams: ['bfp'],
    when: 'during',
    weekdays: [1],
  },
  {
    id: 'clean-fridge-insides',
    suggested: true,
    en: 'Clean the inside of the fridges and freezers',
    es: 'Limpia por dentro los refrigeradores y los congeladores',
    teams: ['shape', 'bfp'],
    when: 'closing',
    weekdays: { shape: [3], bfp: [4] },
  },
  {
    id: 'clean-ovens',
    suggested: true,
    en: 'Wipe the ovens, and clean the proofer and the racks',
    es: 'Limpia los hornos, el proofer y las charolas',
    teams: ['bfp'],
    when: 'closing',
    weekdays: [5],
  },
  {
    id: 'clean-mixer',
    suggested: true,
    en: 'Wipe down the mixer and the dough sheeter completely',
    es: 'Limpia bien la batidora y la laminadora de masa',
    teams: ['shape'],
    when: 'closing',
    weekdays: [5],
  },
  {
    id: 'restock-packaging',
    suggested: true,
    en: 'Restock packaging and labels, and tell a manager if something is low',
    es: 'Repón empaques y etiquetas, y avisa si algo está bajo',
    teams: ['bfp'],
    when: 'during',
    weekdays: [2],
  },
];

export function weekdayOf(dateStr) {
  const [year, month, day] = String(dateStr || '').split('-').map(Number);
  if (!year || !month || !day) return -1;
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function daysFor(task, team) {
  const { weekdays } = task;
  if (Array.isArray(weekdays)) return weekdays;
  if (weekdays && Array.isArray(weekdays[team])) return weekdays[team];
  return [];
}

export function tasksForTeam(dateStr, team, tasks = BOH_TASKS) {
  const weekday = weekdayOf(dateStr);
  return (tasks || []).filter((task) => {
    if (!task || task.enabled === false) return false;
    if (!Array.isArray(task.teams) || !task.teams.includes(team)) return false;
    if (!task.weekdays) return true;
    return daysFor(task, team).includes(weekday);
  });
}

export function completionKey(team, dateStr, taskId) {
  return `${team}|${dateStr}|${taskId}`;
}

function isDone(value) {
  return value === true || value === '1' || value === 'true';
}

export function resolveBohCompletions(rows) {
  const byKey = {};
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    if (!row || row.action !== 'boh_task') return;
    if (!row.taskId || !row.date || !row.team) return;
    const key = completionKey(row.team, row.date, row.taskId);
    const prev = byKey[key];
    const ts = String(row.timeStamp || '');
    if (prev && String(prev.timeStamp || '') > ts) return;
    byKey[key] = {
      taskId: row.taskId,
      team: row.team,
      date: row.date,
      done: isDone(row.done),
      staffName: row.staffName || '',
      staffRef: row.staffRef || '',
      timeStamp: row.timeStamp || '',
    };
  });
  return byKey;
}

export function shouldSurfaceClosing(hour, productionClear = false) {
  if (productionClear) return true;
  return Number(hour) >= CLOSING_SURFACE_HOUR;
}

export function formatTaskClock(iso, lang) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(lang === 'es' ? 'es-MX' : 'en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Denver',
  });
}
