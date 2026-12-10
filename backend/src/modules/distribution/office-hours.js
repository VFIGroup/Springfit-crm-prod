/**
 * Office hours in India Standard Time (UTC+5:30, no daylight saving), so the server's own time
 * zone never matters.
 *
 * officeHours: { enabled, days: [0-6] (0 = Sunday), start: 'HH:MM', end: 'HH:MM' }
 * A shift that ends before it starts (e.g. 20:00-02:00) runs past midnight and belongs to the day
 * it started on.
 */
const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const toMinutes = (hhmm) => {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
};

/** Day of week (0 = Sunday) and minutes since midnight, in IST. */
function istParts(date) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return { day: shifted.getUTCDay(), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

/** Midnight IST of the day `date` falls on. */
export function startOfDayIST(date = new Date()) {
  const shifted = date.getTime() + IST_OFFSET_MS;
  return new Date(shifted - (shifted % DAY_MS) - IST_OFFSET_MS);
}

export function isWithinOfficeHours(officeHours, now = new Date()) {
  if (!officeHours?.enabled) return true;
  const { day, minutes } = istParts(now);
  const start = toMinutes(officeHours.start);
  const end = toMinutes(officeHours.end);
  const days = officeHours.days ?? [];
  if (start < end) return days.includes(day) && minutes >= start && minutes < end;
  if (minutes >= start) return days.includes(day);
  if (minutes < end) return days.includes((day + 6) % 7);
  return false;
}

/** When the next shift starts, or null if we're inside one (or hours are off / no days set). */
export function nextShiftStart(officeHours, now = new Date()) {
  if (!officeHours?.enabled || isWithinOfficeHours(officeHours, now)) return null;
  const days = officeHours.days ?? [];
  if (days.length === 0) return null;
  const midnight = startOfDayIST(now).getTime();
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = new Date(midnight + offset * DAY_MS + toMinutes(officeHours.start) * 60_000);
    if (candidate > now && days.includes(istParts(candidate).day)) return candidate;
  }
  return null;
}
