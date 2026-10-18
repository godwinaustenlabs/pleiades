import { localDate, localToUtc, DAY_MS } from '../time/clock';
import { addDays, weekdayOf } from '../tasks/recurrence';

/**
 * Calendar arithmetic for the emailer, in the configured zone.
 *
 * Built on the time-logging and repeating-task helpers rather than beside them: a
 * day boundary computed two ways is two answers.
 */

export { localDate, addDays };

/** 1 = Monday … 7 = Sunday, for a yyyy-MM-dd. */
export function isoWeekday(date: string): number {
  const d = weekdayOf(date); // 0 = Sunday
  return d === 0 ? 7 : d;
}

/** "HH:MM" → [hour, minute]. */
export function hm(value: string): [number, number] {
  const [h, m] = value.split(':').map(Number);
  return [h || 0, m || 0];
}

/** The UTC instant of a local wall-clock time on a date. */
export function at(date: string, time: string, tz: string): number {
  const [h, m] = hm(time);
  return localToUtc(date, h, m, tz);
}

/** Adds business days (Mon–Fri) or calendar days to a date. */
export function addWorkingDays(date: string, days: number, businessOnly: boolean): string {
  if (!businessOnly) return addDays(date, days);
  let d = date;
  let left = days;
  while (left > 0) {
    d = addDays(d, 1);
    if (isoWeekday(d) <= 5) left--;
  }
  return d;
}

/** The send window for a date, as UTC instants. */
export function windowFor(date: string, window: { start: string; end: string }, tz: string): [number, number] {
  return [at(date, window.start, tz), at(date, window.end, tz)];
}

export const DAY = DAY_MS;
