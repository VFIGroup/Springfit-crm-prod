/**
 * Reading values from customers' spreadsheets, which come in every format: dates as Excel serial
 * numbers, "14/12/2026", "14-Dec-26" or "2026-12-14"; brands as "SPRINGFIT" or "Simmons
 * Beautyrest"; prices as "₹ 12,500.00".
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { addDays, isDay } from '#utils/days.js';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const EXCEL_EPOCH = '1899-12-30'; // Excel's day 0 (it counts 1900 as a leap year, this absorbs that)

const twoDigits = (n) => String(n).padStart(2, '0');
const fullYear = (year) => (year < 100 ? 2000 + year : year);

function dayOf(year, month, date) {
  const day = `${fullYear(year)}-${twoDigits(month)}-${twoDigits(date)}`;
  return isDay(day) ? day : null;
}

const monthNumber = (name) => {
  const index = MONTHS.indexOf(String(name).slice(0, 3).toLowerCase());
  return index === -1 ? null : index + 1;
};

/**
 * "YYYY-MM-DD" from a spreadsheet value, or null. Day-first like Indian dates ("03/04/2026" is
 * 3 April), unless that can't be ("04/23/2026" is 23 April).
 */
export function parseDay(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;

  // Excel serial number (a date cell): 32874 = 1990-01-01, 73051 = 2100-01-01.
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Math.floor(Number(text));
    return serial >= 32874 && serial < 73051 ? addDays(EXCEL_EPOCH, serial) : null;
  }
  let match = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
  if (match) return dayOf(Number(match[1]), Number(match[2]), Number(match[3]));

  match = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s.*)?$/);
  if (match) {
    const [a, b, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (b > 12 && a <= 12) return dayOf(year, a, b);
    return dayOf(year, b, a);
  }
  match = text.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,})\.?[\s,-]+(\d{2}|\d{4})$/);
  if (match && monthNumber(match[2])) return dayOf(Number(match[3]), monthNumber(match[2]), Number(match[1]));

  match = text.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
  if (match && monthNumber(match[1])) return dayOf(Number(match[3]), monthNumber(match[1]), Number(match[2]));
  return null;
}

const squash = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Brand key from "Springfit", "SPRINGFIT MATTRESS", "simmons beautyrest" or "serta"; else null. */
export function parseBrand(value) {
  const text = squash(value);
  if (!text) return null;
  const exact = LEAD_BRANDS.find((brand) => squash(brand.key) === text || squash(brand.label) === text);
  if (exact) return exact.key;
  return LEAD_BRANDS.find((brand) => text.startsWith(squash(brand.key)))?.key ?? null;
}

/** 12500 from "₹ 12,500.00" or "12500"; null when there's no number. */
export function parseAmount(value) {
  const text = String(value ?? '').replace(/[,₹\s]|rs\.?|inr/gi, '');
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? Math.round(number * 100) / 100 : null;
}

/** Whole months from "12", "12 months", "1 year", "2 yrs" or "10 Years"; else null. */
export function parseMonths(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  const match = text.match(/^(\d{1,3})(?:\.0+)?\s*(m|mo|mon|month|months|y|yr|yrs|year|years)?$/);
  if (!match) return null;
  const months = Number(match[1]) * (match[2]?.startsWith('y') ? 12 : 1);
  return months >= 1 && months <= 360 ? months : null;
}

/** "  Ortho   Plus " -> "ortho plus": how product names and aliases are compared. */
export const nameKey = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
