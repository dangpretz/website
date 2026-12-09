// Back-of-house tasks for the dough team (shape) and bake/freeze/pack (bfp).
//
// Edit this list to add, remove, or move a task. Delete a row Drew does not
// want, or set enabled: false. Weekdays are 0 Sunday through 6 Saturday.
// A number array is the same days for every team on the task. An object
// gives each team its own days.
//
// A task with no weekdays is daily. A task with weekdays is weekly.
// Every task is done before the crew leaves. CLOSING_SURFACE_HOUR is when
// that list moves above the pretzel cards (2:00pm Denver), or sooner when
// there is nothing left to make.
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
    when: 'closing',
  },
  {
    id: 'wipe-surfaces',
    en: 'Wipe down all surfaces',
    es: 'Limpia todas las superficies',
    teams: ['shape', 'bfp'],
    when: 'closing',
  },
  {
    id: 'sweep-floors',
    en: 'Sweep the floors',
    es: 'Barre los pisos',
    teams: ['shape', 'bfp'],
    when: 'closing',
  },
  {
    id: 'wash-dishes',
    en: 'Wash the dishes you used and put them in the dish drying area',
    es: 'Lava los trastes que usaste y ponlos en el área de secado',
    teams: ['shape', 'bfp'],
    when: 'closing',
  },
  {
    id: 'fridge-product',
    en: 'Put any product you used back in the fridge, labeled with the date it was opened',
    es: 'Regresa al refri lo que usaste, con la fecha en que se abrió',
    teams: ['shape', 'bfp'],
    when: 'closing',
  },
  {
    id: 'trash-recycling',
    suggested: true,
    en: 'Take out the trash and recycling, and replace the liners',
    es: 'Saca la basura y el reciclaje, y pon bolsas nuevas',
    teams: ['shape', 'bfp'],
    when: 'closing',
  },
  {
    id: 'sanitize-sinks',
    suggested: true,
    en: 'Sanitize the handwash and prep sinks, and restock soap and paper towels',
    es: 'Sanitiza los lavamanos y el fregadero de prep, y repón jabón y toallas',
    teams: ['shape', 'bfp'],
    when: 'closing',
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
    en: 'Clean the bathrooms thoroughly, restock toilet paper, soap, and paper towels, and mop the bathroom floor',
    es: 'Limpia los baños a fondo, repón papel, jabón y toallas, y trapea el piso',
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
    when: 'closing',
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
    when: 'closing',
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

const SHORT_LABELS = {
  'cleanup-area': { es: 'Limpiar área', en: 'Clean the area' },
  'wipe-surfaces': { es: 'Limpiar superficies', en: 'Wipe surfaces' },
  'sweep-floors': { es: 'Barrer', en: 'Sweep' },
  'wash-dishes': { es: 'Lavar trastes', en: 'Wash dishes' },
  'fridge-product': { es: 'Guardar producto con fecha', en: 'Date and store' },
  'trash-recycling': { es: 'Sacar basura', en: 'Take out trash' },
  'sanitize-sinks': { es: 'Sanitizar lavabos', en: 'Sanitize sinks' },
  'mop-floors': { es: 'Trapear cocina', en: 'Mop the kitchen' },
  'pull-tables': { es: 'Mover mesas', en: 'Move the tables' },
  'roll-fridges': { es: 'Mover refri', en: 'Move the fridges' },
  'organize-ingredients': { es: 'Organizar refri', en: 'Organize the fridge' },
  'clean-bathrooms': { es: 'Baños: limpiar, reponer, trapear', en: 'Clean the bathrooms' },
  'clean-line': { es: 'Limpiar línea', en: 'Clean the line' },
  'clean-fridge-insides': { es: 'Limpiar refri', en: 'Clean the fridges' },
  'clean-ovens': { es: 'Limpiar hornos', en: 'Clean the ovens' },
  'clean-mixer': { es: 'Limpiar batidora', en: 'Clean the mixer' },
  'restock-packaging': { es: 'Reponer empaque', en: 'Restock packaging' },
};

export function taskLabel(task, lang) {
  const short = task && SHORT_LABELS[task.id];
  if (short) return lang === 'en' ? short.en : short.es;
  if (!task) return '';
  return lang === 'en' ? task.en : task.es;
}

export function taskDetail(task, lang) {
  if (!task) return '';
  return lang === 'en' ? task.en : task.es;
}

// One line under the short label. Wording comes from the long instruction.
const TASK_HINTS = {
  'cleanup-area': {
    es: 'Deja limpia el área donde trabajaste',
    en: 'Clean up the area where you worked',
  },
  'wipe-surfaces': {
    es: 'Limpia todas las superficies de trabajo',
    en: 'Wipe down all of the work surfaces',
  },
  'sweep-floors': {
    es: 'Barre los pisos del área de trabajo',
    en: 'Sweep the floors in the work area',
  },
  'wash-dishes': {
    es: 'Lava los trastes y déjalos en el secado',
    en: 'Wash the dishes and leave them drying',
  },
  'fridge-product': {
    es: 'Regresa al refri lo usado, con la fecha',
    en: 'Put used product back, labeled with the date',
  },
  'trash-recycling': {
    es: 'Saca la basura y el reciclaje, pon bolsas nuevas',
    en: 'Take out trash and recycling, replace the liners',
  },
  'sanitize-sinks': {
    es: 'Sanitiza lavamanos y fregadero, y repón jabón',
    en: 'Sanitize the sinks and restock soap and towels',
  },
  'mop-floors': {
    es: 'Trapea los pisos de la cocina',
    en: 'Mop the floors in the kitchen',
  },
  'pull-tables': {
    es: 'Saca las mesas y barre debajo de ellas',
    en: 'Pull out the tables and sweep underneath',
  },
  'roll-fridges': {
    es: 'Saca los refrigeradores y trapea detrás',
    en: 'Roll out the refrigerators and mop behind',
  },
  'organize-ingredients': {
    es: 'Organiza secos y refri, y tira lo vencido',
    en: 'Organize dry goods and fridge, toss what expired',
  },
  'clean-bathrooms': {
    es: 'Limpia los baños, repón papel y trapea',
    en: 'Clean the bathrooms, restock paper, and mop',
  },
  'clean-line': {
    es: 'Limpia la máquina de la línea y cámbiala',
    en: 'Clean the line machine and change the line',
  },
  'clean-fridge-insides': {
    es: 'Limpia por dentro los refri y congeladores',
    en: 'Clean the inside of the fridges and freezers',
  },
  'clean-ovens': {
    es: 'Limpia los hornos, el proofer y las charolas',
    en: 'Wipe the ovens and clean the proofer and racks',
  },
  'clean-mixer': {
    es: 'Limpia bien la batidora y la laminadora',
    en: 'Wipe down the mixer and the dough sheeter',
  },
  'restock-packaging': {
    es: 'Repón empaques y etiquetas, y avisa si falta',
    en: 'Restock packaging and labels, and report lows',
  },
};

export function taskHint(task, lang) {
  const hint = task && TASK_HINTS[task.id];
  if (!hint) return '';
  return lang === 'en' ? hint.en : hint.es;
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

export function isWeeklyTask(task) {
  return !!(task && task.weekdays);
}

const WEEKDAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function weekdayName(index, lang) {
  const names = lang === 'es' ? WEEKDAYS_ES : WEEKDAYS_EN;
  return names[index] || '';
}

export function addCalendarDays(dateStr, days) {
  const [year, month, day] = String(dateStr || '').split('-').map(Number);
  if (!year || !month || !day) return '';
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${date.getUTCFullYear()}-${mm}-${dd}`;
}

export function mondayOf(dateStr) {
  const weekday = weekdayOf(dateStr);
  if (weekday < 0) return '';
  const back = weekday === 0 ? 6 : weekday - 1;
  return addCalendarDays(dateStr, -back);
}

// One row per weekly task on its day this week (Monday through Sunday).
// status is done, open (today, not done), missed (earlier day), or upcoming.
export function weeklyOutlook(team, todayStr, completions, tasks = BOH_TASKS) {
  const start = mondayOf(todayStr);
  if (!start) return [];
  const doneMap = completions || {};
  const rows = [];
  (tasks || []).forEach((task) => {
    if (!task || task.enabled === false || !isWeeklyTask(task)) return;
    if (!Array.isArray(task.teams) || !task.teams.includes(team)) return;
    daysFor(task, team).forEach((weekday) => {
      const offset = weekday === 0 ? 6 : weekday - 1;
      const date = addCalendarDays(start, offset);
      const hit = doneMap[completionKey(team, date, task.id)];
      let status = 'upcoming';
      if (date < todayStr) status = hit && hit.done ? 'done' : 'missed';
      else if (date === todayStr) status = hit && hit.done ? 'done' : 'open';
      rows.push({
        task,
        date,
        weekday,
        status,
        staffName: hit && hit.done ? (hit.staffName || '') : '',
        timeStamp: hit && hit.done ? (hit.timeStamp || '') : '',
      });
    });
  });
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.task.id.localeCompare(b.task.id));
  return rows;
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
