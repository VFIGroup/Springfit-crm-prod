/**
 * Reading an exported CSV in pieces, so a big file never sits in memory as a whole: the encoding,
 * the rows, and which column is which. Nothing is guessed about a damaged row: it is reported.
 */
import { repairEncoding } from './history.text.js';

// A field longer than this means a quote was never closed and swallowed the rest of the file.
const MAX_FIELD = 200_000;
const MAX_COLUMNS = 60;

export class CsvError extends Error {}

/** utf-16le, utf-16be or utf-8 from a file's first bytes (utf-8 is checked while reading). */
export function detectEncoding(head) {
  if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le';
  if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be';
  const sample = head.subarray(0, 1000);
  const zeros = (offset) => sample.filter((byte, index) => index % 2 === offset && byte === 0).length;
  if (sample.length > 20 && zeros(1) > sample.length / 4) return 'utf-16le';
  if (sample.length > 20 && zeros(0) > sample.length / 4) return 'utf-16be';
  return 'utf-8';
}

/** The separator of the header line: comma, semicolon or tab. */
function separatorOf(text) {
  const line = text.slice(0, /[\r\n]/.exec(text)?.index ?? text.length);
  const count = (char) => line.split(char).length;
  return [',', ';', '\t'].reduce((best, char) => (count(char) > count(best) ? char : best), ',');
}

/**
 * RFC 4180 (quotes, "" inside quotes, line breaks inside quotes), fed in pieces:
 *   reader.push(text) and reader.end() return the finished rows as arrays of cells.
 * A quote in the middle of an unquoted cell is an ordinary character.
 *
 * ConvertWay writes its files with PHP, which doesn't double a quote after a backslash: {"a":"5\" x"}
 * becomes "{""a"":""5\" x""}". So an odd run of quotes after a backslash doesn't close the cell,
 * unless the cell could really end there (a comma or line break follows and it isn't JSON).
 */
export function createCsvReader() {
  let separator = null;
  let waiting = ''; // until the whole first line is in, to find the separator
  let row = [];
  let field = '';
  let state = 'start'; // start of a cell | plain | quoted | quote (maybe closing) | slash (quotes after a \)
  let quotes = 0;
  let skipNewline = false;
  let count = 0;
  let openedAt = 0;

  const endCell = () => {
    row.push(field);
    field = '';
    state = 'start';
    if (row.length > MAX_COLUMNS)
      throw new CsvError(`Row ${count + 1} has more than ${MAX_COLUMNS} columns.`);
  };

  function read(text) {
    const rows = [];
    const endRow = () => {
      endCell();
      count += 1;
      if (row.length > 1 || row[0] !== '') rows.push({ number: count, cells: row });
      row = [];
    };
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (skipNewline) {
        skipNewline = false;
        if (char === '\n') continue;
      }
      if (state === 'slash') {
        if (char === '"') {
          quotes += 1;
          continue;
        }
        const ends = char === separator || char === '\n' || char === '\r';
        const literal = quotes % 2 === 1 && (!ends || field.startsWith('{"'));
        field += '"'.repeat(literal ? (quotes + 1) / 2 : Math.floor(quotes / 2));
        state = literal || quotes % 2 === 0 ? 'quoted' : 'plain';
      }
      if (state === 'quoted') {
        if (char === '"' && field.endsWith('\\')) {
          state = 'slash';
          quotes = 1;
        } else if (char === '"') state = 'quote';
        else field += char;
        if (field.length > MAX_FIELD)
          throw new CsvError(
            `The quote opened in row ${openedAt} is never closed, so the rest of the file can't be read.`,
          );
        continue;
      }
      if (state === 'quote') {
        if (char === '"') {
          field += '"';
          state = 'quoted';
          continue;
        }
        state = 'plain'; // it was the closing quote
      }
      if (char === '"' && state === 'start') {
        state = 'quoted';
        openedAt = count + 1;
      } else if (char === separator) endCell();
      else if (char === '\n' || char === '\r') {
        skipNewline = char === '\r';
        endRow();
      } else {
        field += char;
        state = 'plain';
      }
    }
    return rows;
  }

  return {
    push(text) {
      if (separator) return read(text);
      waiting += text;
      if (!/[\r\n]/.test(waiting) && waiting.length < MAX_FIELD) return [];
      const start = waiting.charCodeAt(0) === 0xfeff ? waiting.slice(1) : waiting;
      separator = separatorOf(start);
      waiting = '';
      return read(start);
    },
    end() {
      const rows = separator ? [] : this.push('\n');
      if (state !== 'quoted' && (field !== '' || row.length > 0 || state !== 'start'))
        rows.push(...read('\n'));
      if (state === 'quoted')
        throw new CsvError(
          `The quote opened in row ${openedAt} is never closed, so the rest of the file can't be read.`,
        );
      return rows;
    },
  };
}

const HEADERS = {
  type: ['message type', 'type'],
  message: ['message', 'message text', 'text', 'content'],
  phone: ['sent to', 'phone', 'phone number', 'mobile', 'number', 'contact'],
  date: ['date', 'sent time', 'time', 'timestamp', 'created at'],
  status: ['status', 'delivery status'],
  country: ['country', 'country code'],
  category: ['category', 'message category'],
  repliedBy: ['replied by', 'agent', 'agent name', 'sender name'],
};
const REQUIRED = { message: 'Message', phone: 'Sent to', date: 'Date' };

/** The header row -> { columns: { phone: 2, … }, width }. Throws when a needed column is missing. */
export function readHeader(cells) {
  const names = cells.map((cell) =>
    repairEncoding(cell)
      .text.trim()
      .toLowerCase()
      .replace(/[_\s]+/g, ' '),
  );
  const columns = {};
  for (const [key, known] of Object.entries(HEADERS)) {
    const index = known.map((name) => names.indexOf(name)).find((position) => position >= 0);
    if (index !== undefined) columns[key] = index;
  }
  const missing = Object.keys(REQUIRED).filter((key) => columns[key] === undefined);
  if (missing.length) {
    throw new CsvError(
      `This doesn't look like a ConvertWay chat export: no column named ${missing.map((key) => `"${REQUIRED[key]}"`).join(' or ')}.`,
    );
  }
  if (columns.category === undefined && columns.type === undefined) {
    throw new CsvError(
      'This doesn\'t look like a ConvertWay chat export: no column named "Category" or "Message type".',
    );
  }
  return { columns, width: cells.length };
}
