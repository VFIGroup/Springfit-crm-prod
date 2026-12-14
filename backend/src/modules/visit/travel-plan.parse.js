/**
 * Reading managers' monthly travel plans (Excel or CSV, already turned into rows of text by the
 * browser): finding the columns, reading the dates, and matching shop and people names.
 * Pure functions with no database access, so they are easy to test. See docs/field-visits.md.
 *
 * The usual sheet (one per executive) looks like:
 *
 *   TOUR PLAN FOR THE MONTH OF DECEMBER 2026
 *   S.NO | EMPLOYEE NAME | BASE LOCATION | STATE | VISIT MONTH | VISIT DATE | VISIT CITY |
 *        NAME OF STORE 1 | NEW/ROUTINE VISIT | NAME OF STORE 2 | NEW/ROUTINE VISIT | … | TOTAL STORE VISIT
 *   1    | ARUN KM       | BANGALORE     | KARNATAKA | DECEMBER | 01.12.2026 | BANGALORE |
 *        LOTUS FURNITURE | NEW | MAPLE DECOR | ROUTINE | … | 5
 *
 * Columns are found by their headings, so the order and the number of store columns can change.
 */

const HEADER_SCAN_ROWS = 15;

/** Collapses whitespace and trims. */
export const tidy = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Words for comparing names: uppercase, accents removed, "&" -> AND, punctuation dropped, and
 * single letters joined ("A K TRADERS" -> ["AK", "TRADERS"]).
 */
export function nameWords(value) {
  const words = tidy(value)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/\bM\s*\/\s*S\b/g, ' ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  const joined = [];
  let initials = '';
  for (const word of words) {
    if (/^[A-Z]$/.test(word)) {
      initials += word;
      continue;
    }
    if (initials) joined.push(initials);
    initials = '';
    joined.push(word);
  }
  if (initials) joined.push(initials);
  return joined;
}

/** "Sri Ganesh Furniture." -> "SRI GANESH FURNITURE" (for keys and exact comparisons). */
export const normalizeName = (value) => nameWords(value).join(' ');

/** Old and new spellings of the same city, so "BANGALORE" in a sheet finds dealers in "Bengaluru". */
const CITY_ALIASES = {
  BANGALORE: 'BENGALURU',
  BANGLORE: 'BENGALURU',
  BENGALORE: 'BENGALURU',
  MYSORE: 'MYSURU',
  TUMKUR: 'TUMAKURU',
  SHIMOGA: 'SHIVAMOGGA',
  DAVANGERE: 'DAVANAGERE',
  MANGALORE: 'MANGALURU',
  HUBLI: 'HUBBALLI',
  BELGAUM: 'BELAGAVI',
  GULBARGA: 'KALABURAGI',
  BELLARY: 'BALLARI',
  BIJAPUR: 'VIJAYAPURA',
  HOSPET: 'HOSAPETE',
  CHIKMAGALUR: 'CHIKKAMAGALURU',
  GURGAON: 'GURUGRAM',
  BOMBAY: 'MUMBAI',
  CALCUTTA: 'KOLKATA',
  MADRAS: 'CHENNAI',
  TRIVANDRUM: 'THIRUVANANTHAPURAM',
  COCHIN: 'KOCHI',
  CALICUT: 'KOZHIKODE',
  TRICHUR: 'THRISSUR',
  QUILON: 'KOLLAM',
  BARODA: 'VADODARA',
  POONA: 'PUNE',
  VIZAG: 'VISAKHAPATNAM',
  'NEW DELHI': 'DELHI',
  ALLAHABAD: 'PRAYAGRAJ',
  PONDICHERRY: 'PUDUCHERRY',
  TRICHY: 'TIRUCHIRAPPALLI',
  BENARES: 'VARANASI',
  BANARAS: 'VARANASI',
};

/** One spelling per city: "Bangalore", "BENGALURU " -> "BENGALURU". */
export function cityKey(value) {
  const name = normalizeName(value);
  return CITY_ALIASES[name] ?? name;
}

/** Words that say what kind of shop it is rather than which one; they count for little. */
const COMMON_WORDS = new Set(
  (
    'THE AND OF CO COMPANY PVT LTD PRIVATE LIMITED LLP FURNITURE FURNITURES FURNISHING FURNISHINGS ' +
    'FURNISH FURNISHERS HOME HOMES HOUSE ENTERPRISE ENTERPRISES TRADER TRADERS TRADING AGENCY AGENCIES ' +
    'MARKETING MATTRESS MATTRESSES BEDDING BEDDINGS DECOR DECORS STUDIO GALLERY HANDLOOM HANDLOOMS ' +
    'ELECTRONICS APPLIANCES WORLD MALL CONCEPT CONCEPTS STORE STORES SHOP SHOPPE INTERIOR INTERIORS ' +
    'CENTRE CENTER EMPORIUM SONS BROTHERS BROS SALES SERVICES DISTRIBUTOR DISTRIBUTORS MART POINT ' +
    'PALACE HUB COLLECTION COLLECTIONS CREATION CREATIONS SOLUTIONS INDUSTRIES SRI SHRI SREE SHREE NEW ' +
    'ROAD NAGAR FABRICS FABRIC CURTAINS SLEEP COIR FOAM'
  ).split(' '),
);
const COMMON_WEIGHT = 0.25;

/** Levenshtein distance (small strings only). */
function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length];
}

/** Same word, allowing a typing slip or a cut-off ending: VELVIT~VELVET, INTERIO~INTERIOR. */
export function sameWord(a, b) {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  if (shorter < 4) return false;
  if (a.startsWith(b) || b.startsWith(a)) return true;
  return longer >= 5 && 1 - editDistance(a, b) / longer >= 0.75;
}

/** Words with weights: common words and the shop's own city count for little. */
function weighted(words, city) {
  return words.map((text) => ({
    text,
    weight: COMMON_WORDS.has(text) || (city && cityKey(text) === city) ? COMMON_WEIGHT : 1,
  }));
}

/** First two letters of each word (all, and the telling ones), for a quick "could match" test. */
function heads(words) {
  return {
    heads: new Set(words.map((word) => word.text.slice(0, 2))),
    distinctHeads: new Set(words.filter((word) => word.weight === 1).map((word) => word.text.slice(0, 2))),
  };
}

/** Prepared once per dealer, then compared with every name in the plan. */
export function prepareDealer(dealer) {
  const city = cityKey(dealer.city);
  const words = weighted(nameWords(dealer.name), city);
  return {
    dealer,
    city,
    normalized: words.map((word) => word.text).join(' '),
    code: tidy(dealer.code).toUpperCase(),
    words,
    joined: words.map((word) => word.text).join(''),
    area: nameWords(dealer.area).filter((word) => !COMMON_WORDS.has(word)),
    aliases: new Set(dealer.aliases ?? []),
    ...heads(words),
  };
}

/** Prepared once per shop name in the plan. */
export function prepareName(name, city) {
  const key = cityKey(city);
  const words = weighted(nameWords(name), key);
  return {
    city: key,
    normalized: words.map((word) => word.text).join(' '),
    words,
    joined: words.map((word) => word.text).join(''),
    ...heads(words),
  };
}

/**
 * Cheap test before scoring: a pair can only score well if a telling word on one side starts
 * like some word on the other. Skips most of a long dealer list.
 */
function mightMatch(plan, dealer) {
  if (plan.joined === dealer.joined) return true;
  if (plan.distinctHeads.size === 0 && dealer.distinctHeads.size === 0) return true;
  for (const head of plan.distinctHeads) if (dealer.heads.has(head)) return true;
  for (const head of dealer.distinctHeads) if (plan.heads.has(head)) return true;
  return false;
}

/**
 * Weighted share of `from`'s words found in `to`. `extra` (the dealer's area) never counts as
 * found; it only tells whether a leftover word names the area ("BANSAL FURNITURE RAJAJINAGAR").
 */
function overlap(from, to, extra = []) {
  let total = 0;
  let found = 0;
  let distinct = 0;
  let distinctFound = 0;
  let extraHit = false;
  for (const word of from) {
    total += word.weight;
    if (word.weight === 1) distinct += 1;
    if (to.some((other) => sameWord(word.text, other.text))) {
      found += word.weight;
      if (word.weight === 1) distinctFound += 1;
    } else if (extra.some((other) => sameWord(word.text, other))) extraHit = true;
  }
  return { total, found, share: total > 0 ? found / total : 0, distinct, distinctFound, extraHit };
}

/**
 * How alike a name in the plan is to a dealer, from 0 to 1.
 * - the same name (after tidying) is 1;
 * - one name being the whole of the other plus a word or two (an area, a city) is about 0.9;
 * - names that share only words like "furniture" or "home" score 0.4 at most;
 * - a leftover word that is the dealer's area adds a little, to pick the right branch.
 */
export function nameScore(plan, dealer) {
  if (!plan.normalized || !dealer.normalized) return 0;
  if (plan.normalized === dealer.normalized || plan.joined === dealer.joined) return 1;
  const there = overlap(plan.words, dealer.words, dealer.area);
  const back = overlap(dealer.words, plan.words);
  const sharedDistinct = there.distinctFound + back.distinctFound > 0;
  const onlyCommon = there.distinct === 0 && back.distinct === 0;
  let score = (there.found + back.found) / (there.total + back.total);
  // One name wholly inside the other: "BANSAL FURNITURE" in "Bansal furniture rajajinagar".
  const whole = Math.max(there.share, back.share) >= 0.999;
  if (whole && (sharedDistinct || onlyCommon)) score = Math.max(score, 0.9);
  // Nothing that tells shops apart is shared ("RAHUL FURNITURE" vs "BANSAL FURNITURE").
  if (!sharedDistinct && !onlyCommon) score = Math.min(score, 0.4);
  if (there.extraHit && sharedDistinct) score += 0.05;
  return Math.min(1, Math.round(score * 1000) / 1000);
}

export const MATCH_SCORE = 0.85; // at or above (and clearly ahead of the next): matched on its own
export const CHOOSE_SCORE = 0.6; // at or above: likely the same shop, but someone must confirm
const SAME_NAME_SCORE = 0.95; // a dealer in another city is only offered when the name is the same
const SUGGEST_SCORE = 0.45; // shown as a suggestion
const CLEAR_LEAD = 0.1;
const MAX_CANDIDATES = 5;

/**
 * Finds the dealer a plan's shop name means. Returns
 *   { kind: 'matched', dealer, candidates }  sure enough to use without asking,
 *   { kind: 'choose', dealer: null, candidates }  a person must pick (or add it as a new shop),
 *   { kind: 'new', dealer: null, candidates }  not in the CRM (candidates are loose suggestions).
 * Only dealers in the plan's city are matched on their own; one elsewhere with the same name is
 * offered as a choice (the sheet may name an area as the city). Each candidate has
 * { dealer, score, sameCity }. A dealer code ("D-0042") written as the name matches directly, and
 * so does a name someone already picked this dealer for (its `aliases`, "NAME|CITY").
 */
export function matchShop(name, city, prepared) {
  const code = tidy(name).toUpperCase();
  if (/^D-\d{3,}$/.test(code)) {
    const byCode = prepared.find((item) => item.code === code);
    if (byCode) return { kind: 'matched', dealer: byCode.dealer, candidates: [] };
  }
  const plan = prepareName(name, city);
  const aliasKey = `${plan.normalized}|${plan.city}`;
  const here = [];
  const elsewhere = [];
  for (const item of prepared) {
    // Someone picked this dealer for this very name and city before.
    const alias = item.aliases.has(aliasKey);
    if (!alias && !mightMatch(plan, item)) continue;
    const score = alias ? 1 : nameScore(plan, item);
    if (score < SUGGEST_SCORE) continue;
    (plan.city && item.city !== plan.city && !alias ? elsewhere : here).push({ item, score, alias });
  }
  const byScore = (a, b) => b.score - a.score || a.item.dealer.name.localeCompare(b.item.dealer.name);
  here.sort(byScore);
  elsewhere.sort(byScore);
  const candidates = [
    ...here.map((entry) => ({ ...entry, sameCity: true })),
    ...elsewhere.map((entry) => ({ ...entry, sameCity: false })),
  ]
    .slice(0, MAX_CANDIDATES)
    .map(({ item, score, sameCity }) => ({ dealer: item.dealer, score, sameCity }));
  const remembered = here.filter((entry) => entry.alias);
  if (remembered.length === 1) return { kind: 'matched', dealer: remembered[0].item.dealer, candidates };
  const [best, next] = here;
  // The very same name in the same city is that shop, unless two shops share the name.
  const onlyExact = best?.score === 1 && next?.score !== 1;
  if (onlyExact || (best && best.score >= MATCH_SCORE && (!next || next.score < best.score - CLEAR_LEAD))) {
    return { kind: 'matched', dealer: best.item.dealer, candidates };
  }
  if ((best && best.score >= CHOOSE_SCORE) || elsewhere[0]?.score >= SAME_NAME_SCORE) {
    return { kind: 'choose', dealer: null, candidates };
  }
  return { kind: 'new', dealer: null, candidates };
}

// ---- People ---------------------------------------------------------------------------------

const compact = (value) => nameWords(value).join('');

/**
 * The field executive a sheet is for, from the name written in it ("ARUN KM", or the sheet's
 * name "arun k m"). Returns { person, guesses }: `person` only when it's clearly one person.
 */
export function matchPerson(written, people) {
  const key = compact(written);
  if (!key) return { person: null, guesses: [] };
  const exact = people.filter((person) => compact(person.name) === key);
  if (exact.length === 1) return { person: exact[0], guesses: [] };
  const words = nameWords(written).map((text) => ({ text, weight: 1 }));
  const scored = people
    .map((person) => {
      const theirs = nameWords(person.name).map((text) => ({ text, weight: 1 }));
      const there = overlap(words, theirs);
      const back = overlap(theirs, words);
      return {
        person,
        score: (there.found + back.found) / (there.total + back.total || 1),
        all: there.share === 1,
      };
    })
    .filter((item) => item.score >= 0.5 || item.all)
    .sort((a, b) => b.score - a.score || a.person.name.localeCompare(b.person.name));
  const [best, next] = scored;
  if (best && best.score >= 0.9 && (!next || next.score < best.score - CLEAR_LEAD)) {
    return { person: best.person, guesses: [] };
  }
  return { person: null, guesses: scored.slice(0, 5).map((item) => item.person) };
}

// ---- Columns and rows -----------------------------------------------------------------------

/** What a heading cell is about. Order matters: "NAME OF STORE 1" is a store, not a person. */
export function columnRole(heading) {
  const text = normalizeName(heading);
  if (!text) return null;
  if (/\b(TOTAL|COUNT|NO OF|NUMBER OF)\b/.test(text)) return 'ignore';
  if (/^(S|SR|SL|SERIAL)? ?NO$|^SNO$|^SRNO$|^SLNO$|^SERIAL\b|^SN$/.test(text)) return 'ignore';
  if (/NEW.*ROUTINE|ROUTINE.*NEW|\bVISIT TYPE\b|\bTYPE OF VISIT\b|\bPURPOSE\b/.test(text)) return 'flag';
  if (/\bCODE\b/.test(text)) return 'ignore';
  if (
    /\b(STORE|STORES|SHOP|SHOPS|DEALER|DEALERS|OUTLET|OUTLETS|PARTY|COUNTER|RETAILER|CUSTOMER)\b/.test(text)
  ) {
    return 'store';
  }
  if (/\bDATE\b/.test(text)) return 'date';
  if (/\b(EMPLOYEE|EXECUTIVE|EMP|SALESMAN|SALESPERSON|STAFF|PERSON)\b/.test(text) || text === 'NAME') {
    return 'employee';
  }
  if (/\b(BASE|HQ|HEADQUARTERS?|HEAD QUARTERS?)\b/.test(text)) return 'ignore';
  if (/\bSTATE\b/.test(text)) return 'state';
  if (/\bMONTH\b/.test(text)) return 'month';
  if (/\b(CITY|TOWN|PLACE|LOCATION|AREA|ROUTE|MARKET|DESTINATION|BEAT)\b/.test(text)) return 'city';
  return null;
}

/**
 * The heading row (among the first few) and what each column holds. A store column may be
 * followed by its NEW/ROUTINE column. Null when there's no date column or no store column.
 */
export function findColumns(rows) {
  for (let index = 0; index < Math.min(rows.length, HEADER_SCAN_ROWS); index += 1) {
    const roles = (rows[index] ?? []).map(columnRole);
    const columns = { index, stores: [] };
    roles.forEach((role, column) => {
      if (role === 'store') columns.stores.push({ name: column, flag: null });
      else if (role === 'flag') {
        const last = columns.stores.at(-1);
        if (last && last.flag === null) last.flag = column;
      } else if (role && role !== 'ignore' && columns[role] === undefined) columns[role] = column;
    });
    if (columns.date !== undefined && columns.stores.length > 0) return columns;
  }
  return null;
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const monthNumber = (word) => {
  const index = MONTH_NAMES.indexOf(String(word).slice(0, 3).toUpperCase());
  return index === -1 ? null : index + 1;
};

const pad = (number) => String(number).padStart(2, '0');

function validDay(year, month, day) {
  if (!year || !month || !day || month > 12 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

const fullYear = (value) => {
  const year = Number(value);
  return value && String(value).length <= 2 ? 2000 + year : year;
};

/** The year closest to `today` for a day and month written without one. */
function nearestYear(month, day, today) {
  const year = Number(today.slice(0, 4));
  const options = [year - 1, year, year + 1].map((candidate) => validDay(candidate, month, day));
  const at = (value) => (value ? new Date(`${value}T00:00:00Z`).getTime() : Infinity);
  const now = at(today);
  return options.reduce((best, value) =>
    Math.abs(at(value) - now) < Math.abs(at(best) - now) ? value : best,
  );
}

/**
 * A visit day as "YYYY-MM-DD", from what managers type: "01.12.2026", "1/12/26", "2026-12-01",
 * "1 Dec 2026", "Dec 1", an Excel date number (46357), or just "1" with the month known from the
 * sheet. Days come first (Indian style). Null when it isn't a date.
 */
export function parseDay(raw, { month, year, today } = {}) {
  let value = tidy(raw)
    .replace(/\((.*?)\)/g, ' ')
    .replace(/\b(MON|TUE|WED|THU|FRI|SAT|SUN)[A-Z]*\b,?/gi, ' ')
    .replace(/(\d)(ST|ND|RD|TH)\b/gi, '$1');
  value = tidy(value);
  if (!value) return null;

  // An Excel date cell arrives as its serial number: days since 30 Dec 1899.
  if (/^\d{5}(\.\d+)?$/.test(value)) {
    const serial = Math.floor(Number(value));
    if (serial < 30_000 || serial > 80_000) return null;
    return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
  }
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(value);
  if (match) return validDay(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{2}|\d{4})$/.exec(value);
  if (match) return validDay(fullYear(match[3]), Number(match[2]), Number(match[1]));
  match = /^(\d{1,2})\s*[-/. ]\s*([A-Za-z]{3,9})\.?\s*[-/., ]?\s*(\d{2}|\d{4})?$/.exec(value);
  if (match && monthNumber(match[2])) {
    const m = monthNumber(match[2]);
    const d = Number(match[1]);
    if (match[3]) return validDay(fullYear(match[3]), m, d);
    return year ? validDay(year, m, d) : today ? nearestYear(m, d, today) : null;
  }
  match = /^([A-Za-z]{3,9})\.?\s*[-/. ]\s*(\d{1,2})\s*,?\s*(\d{2}|\d{4})?$/.exec(value);
  if (match && monthNumber(match[1])) {
    const m = monthNumber(match[1]);
    const d = Number(match[2]);
    if (match[3]) return validDay(fullYear(match[3]), m, d);
    return year ? validDay(year, m, d) : today ? nearestYear(m, d, today) : null;
  }
  match = /^(\d{1,2})$/.exec(value);
  if (match && month) {
    const d = Number(match[1]);
    return year ? validDay(year, month, d) : today ? nearestYear(month, d, today) : null;
  }
  return null;
}

/** Month and year written above the table or in a month column ("TOUR PLAN … DECEMBER 2026"). */
function dateContext(rows, columns) {
  const context = {};
  const text = rows.slice(0, columns.index).flat().map(tidy).join(' ').toUpperCase();
  const firstMonth = /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\b/.exec(text);
  if (firstMonth) context.month = monthNumber(firstMonth[1]);
  const firstYear = /\b(20\d\d)\b/.exec(text);
  if (firstYear) context.year = Number(firstYear[1]);
  if (!context.month && columns.month !== undefined) {
    const below = rows.slice(columns.index + 1).find((row) => monthNumber(tidy(row[columns.month])));
    if (below) context.month = monthNumber(tidy(below[columns.month]));
  }
  return context;
}

/** Days with no work: "SUNDAY" in the city column, "HOLIDAY", "LEAVE", "WEEK OFF". */
const DAY_OFF = /^(SUNDAY|HOLIDAY|LEAVE|WEEK ?OFF|WEEKLY OFF|OFF|OFF DAY|PUBLIC HOLIDAY|FESTIVAL|ON LEAVE)$/;

/** Entries in a store column that aren't shops. */
const NOT_A_SHOP = [
  /\bDEALER SEARCH\b/,
  /\bNEW DEALERS?\b$/,
  /\bMONTH END\b/,
  /\bCLOSING\b/,
  /\bMEETING\b/,
  /\bTRAINING\b/,
  /\bHOLIDAY\b/,
  /\bLEAVE\b/,
  /\bWEEK ?OFF\b/,
  /^(SUNDAY|OFF|NEW|ROUTINE|NA|N A|NIL|NONE|TRAVEL|TRAVELLING|TRAVELING|OFFICE|OFFICE WORK|HO|HEAD OFFICE|REPORTING|MARKET VISIT|MARKET SURVEY|SURVEY|DO|DITTO)$/,
];

export function dayOff(value) {
  const text = normalizeName(value);
  return text && DAY_OFF.test(text) ? tidy(value) : null;
}

export const isNotAShop = (name) => {
  const text = normalizeName(name);
  return !text || NOT_A_SHOP.some((pattern) => pattern.test(text));
};

/** "A K TRADERS [DISTRIBUTOR PLACE ]" -> { name: "A K TRADERS", note: "Distributor place" }. */
export function splitShopName(raw) {
  const notes = [];
  const name = tidy(
    String(raw ?? '').replace(/\[([^\]]*)\]?|\(([^)]*)\)?/g, (_, square, round) => {
      const note = tidy(square ?? round);
      if (note) notes.push(note);
      return ' ';
    }),
  );
  const note = notes.join('; ');
  return { name, note: note ? note.charAt(0).toUpperCase() + note.slice(1).toLowerCase() : '' };
}

/** NEW/ROUTINE column -> visit purpose. */
export const purposeOf = (flag) => (/\bNEW\b/.test(normalizeName(flag)) ? 'new_shop' : 'routine');

const GENERIC_SHEET = /^(SHEET|SHEET ?\d+|TRAVEL PLAN|TOUR PLAN|PLAN)$/;

/**
 * Turns the files' rows into plans: one per executive per sheet, each with its days and stops.
 * Blank cells in the employee column take the name above (merged cells). Returns
 * { plans, problems }.
 */
export function readTravelPlans(files, { today } = {}) {
  const plans = [];
  const problems = [];
  files.forEach((file, fileIndex) => {
    file.sheets.forEach((sheet, sheetIndex) => {
      const rows = (sheet.rows ?? []).map((row) => (row ?? []).map(tidy));
      if (!rows.some((row) => row.some(Boolean))) return;
      const columns = findColumns(rows);
      if (!columns) {
        problems.push({
          file: file.name,
          sheet: sheet.name ?? '',
          message: 'No heading row with a date column and a store column was found',
        });
        return;
      }
      const context = { ...dateContext(rows, columns), today };
      const sheetName = tidy(sheet.name);
      const sheetPerson = GENERIC_SHEET.test(normalizeName(sheetName)) ? '' : sheetName;
      const byPerson = new Map();
      let employee = '';
      for (let index = columns.index + 1; index < rows.length; index += 1) {
        const cells = rows[index];
        const cell = (column) => (column === undefined || column === null ? '' : (cells[column] ?? ''));
        if (cell(columns.employee)) employee = cell(columns.employee);
        const rawDate = cell(columns.date);
        const city = cell(columns.city);
        const stops = columns.stores
          .map(({ name, flag }) => ({ raw: cell(name), flag: cell(flag) }))
          .filter((stop) => stop.raw);
        const off = dayOff(city) ?? dayOff(rawDate) ?? (stops.length === 1 ? dayOff(stops[0].raw) : null);
        const date = parseDay(rawDate, context);
        if (!date && stops.length === 0) continue; // a blank, total or notes row
        const written = employee || sheetPerson;
        const personKey = compact(written);
        const key = `${fileIndex}:${sheetIndex}:${personKey}`;
        if (!byPerson.has(key)) {
          byPerson.set(key, {
            key,
            fileName: file.name,
            sheet: sheetName,
            employee: written,
            days: [],
          });
        }
        byPerson.get(key).days.push({
          line: index + 1,
          rawDate,
          date,
          city,
          state: cell(columns.state),
          off: off && stops.every((stop) => dayOff(stop.raw) || isNotAShop(stop.raw)) ? off : null,
          stops: stops.map((stop) => {
            const { name, note } = splitShopName(stop.raw);
            return { raw: stop.raw, name, note, purpose: purposeOf(stop.flag) };
          }),
        });
      }
      plans.push(...byPerson.values());
    });
  });
  return { plans, problems };
}
