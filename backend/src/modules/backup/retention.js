/**
 * Where a backup goes in the bucket, and for how long:
 *
 *   daily/2026-12-28/<name>/     every run
 *   weekly/2026-W53/<name>/      the first good run of an ISO week
 *   monthly/2026-12/<name>/      the first good run of a month
 *
 * "First good run", not "Sunday" or "the 1st": a missed night doesn't cost a whole month. The bucket
 * deletes by age (S3 lifecycle rules), so nothing on the server can delete a backup. Days are IST.
 */
import { istDay } from '#utils/days.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** "2026-12-28" -> "2026-W53" (ISO 8601: weeks start on Monday, week 1 has the first Thursday). */
export function isoWeek(day) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7)); // this week's Thursday
  const year = date.getUTCFullYear();
  const week = Math.ceil(((date - Date.UTC(year, 0, 1)) / DAY_MS + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The folder of each tier for a backup made at `at`. Tiers that keep nothing are left out. */
export function tierFolders(at, keep) {
  const day = istDay(at);
  return [
    { tier: 'daily', folder: `daily/${day}/`, keep: keep.daily },
    { tier: 'weekly', folder: `weekly/${isoWeek(day)}/`, keep: keep.weekly },
    { tier: 'monthly', folder: `monthly/${day.slice(0, 7)}/`, keep: keep.monthly },
  ].filter((entry) => entry.keep > 0);
}

/** How many days the bucket should keep each tier. */
export const retentionDays = (keep) => ({
  daily: keep.daily,
  weekly: keep.weekly * 7,
  monthly: keep.monthly * 31,
});

/** Do the bucket's lifecycle rules do what .env says? */
export function retentionMatches(rules, keep) {
  return Object.entries(retentionDays(keep)).every(([tier, days]) => {
    if (days === 0) return true;
    const rule = rules.find(
      (item) => item.Status === 'Enabled' && (item.Filter?.Prefix ?? item.Prefix) === `${tier}/`,
    );
    return rule?.Expiration?.Days === days;
  });
}
