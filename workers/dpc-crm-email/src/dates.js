const DENVER = 'America/Denver';

export function denverCalendarDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DENVER,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const value = (type) => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : '';
  };
  return `${value('year')}-${value('month').padStart(2, '0')}-${value('day').padStart(2, '0')}`;
}

export function parseYmd(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

export function addCalendarDays(ymd, days) {
  const dt = parseYmd(ymd);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function weekdayUtcNoon(ymd) {
  return parseYmd(ymd).getUTCDay();
}

export function isWeekend(ymd) {
  const day = weekdayUtcNoon(ymd);
  return day === 0 || day === 6;
}

export function nextBusinessDay(ymd) {
  let cursor = addCalendarDays(ymd, 1);
  while (isWeekend(cursor)) cursor = addCalendarDays(cursor, 1);
  return cursor;
}

export function addBusinessDays(ymd, count) {
  let cursor = ymd;
  let left = count;
  while (left > 0) {
    cursor = addCalendarDays(cursor, 1);
    if (!isWeekend(cursor)) left -= 1;
  }
  return cursor;
}

export function businessDaysBetween(startYmd, endYmd) {
  if (!startYmd || !endYmd || endYmd <= startYmd) return 0;
  let cursor = startYmd;
  let days = 0;
  while (cursor < endYmd) {
    cursor = addCalendarDays(cursor, 1);
    if (!isWeekend(cursor) && cursor <= endYmd) days += 1;
  }
  return days;
}

export function gmailAfterQuery(date) {
  const ymd = denverCalendarDate(date);
  const [y, m, d] = ymd.split('-');
  return `after:${y}/${m}/${d}`;
}
