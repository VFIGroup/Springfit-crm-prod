/**
 * Calendar days in India time (IST), as "YYYY-MM-DD" strings. Visits, warranties, tickets and
 * reports all count days this way, so a day never depends on the server's own time zone.
 */
export const IST_OFFSET_MS = 330 * 60 * 1000;

/** "2026-12-14": the IST calendar day `date` falls on. */
export const istDay = (date = new Date()) =>
  new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** "2026-12-14" + 3 -> "2026-12-17" */
export function addDays(day, count) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}

/** The first moment of an IST day, as a Date (00:00 IST). */
export const startOfIstDay = (day) => new Date(new Date(`${day}T00:00:00Z`).getTime() - IST_OFFSET_MS);

/** The last moment of an IST day, as a Date (23:59:59.999 IST). */
export const endOfIstDay = (day) =>
  new Date(new Date(`${day}T00:00:00Z`).getTime() - IST_OFFSET_MS + 86_400_000 - 1);

/** True for a real calendar day written "YYYY-MM-DD" ("2026-02-30" is not). */
export function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

const daysInMonth = (year, monthIndex) => new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

/** The same day `count` months later, kept inside the month: "2024-01-31" + 1 -> "2024-02-29". */
export function addMonthsDay(day, count) {
  const [year, month, date] = day.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + count, 1));
  const last = daysInMonth(target.getUTCFullYear(), target.getUTCMonth());
  target.setUTCDate(Math.min(date, last));
  return target.toISOString().slice(0, 10);
}

/**
 * The last day covered by a term of `months` starting on `startDay` (both days included):
 * "2026-01-15" + 12 -> "2027-01-14". When the start date doesn't exist in the final month
 * ("2024-02-29" + 12, "2026-01-31" + 1) the term runs to that month's last day.
 */
export function termEndDay(startDay, months) {
  const date = Number(startDay.slice(8, 10));
  const sameDay = addMonthsDay(startDay, months);
  return Number(sameDay.slice(8, 10)) < date ? sameDay : addDays(sameDay, -1);
}

/**
 * Months of a term used by `day`, counting a started month as a whole one:
 * start "2026-01-15": "2026-01-15" -> 0, "2026-01-16" -> 1, "2026-02-15" -> 1, "2026-02-16" -> 2.
 */
export function monthsUsed(startDay, day) {
  if (day <= startDay) return 0;
  let months = 0;
  while (addMonthsDay(startDay, months + 1) <= day) months += 1;
  return addMonthsDay(startDay, months) === day ? months : months + 1;
}
