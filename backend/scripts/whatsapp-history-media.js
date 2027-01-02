/**
 * Keeps a copy of the photos and files in ConvertWay's chat exports before ConvertWay deletes them
 * (docs/whatsapp-history-media.md). Works on the CSV files only: no database, no CRM settings.
 *
 *   node scripts/whatsapp-history-media.js <folder with CSVs>                       # only counts
 *   node scripts/whatsapp-history-media.js <folder with CSVs> --save <new folder>   # downloads
 *
 * Only ConvertWay's own storage is asked, without any sign-in or cookies; other links in messages
 * (many are spam) are never opened. Run it again to fetch what is missing. Never save into the
 * repository: these are customers' files. manifest.csv has links and checksums, messages.csv says which
 * message (export and row) each file belongs to. Neither has phone numbers.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCsvReader, readHeader } from '../src/modules/whatsapp/history/history.csv.js';
import { cleanMessage, unpackMessage } from '../src/modules/whatsapp/history/history.text.js';

const HOSTS = new Set([
  'convertway-378311506727.s3.ap-south-1.amazonaws.com',
  'convertway-378311506727.s3-ap-south-1.amazonaws.com',
]);
const MAX_BYTES = 100 * 1024 * 1024; // WhatsApp's own limit for documents
const AT_ONCE = 3;
const TRIES = 3;
const TIMEOUT_MS = 60_000;

const ours = (link) => {
  const url = new URL(link);
  return url.protocol === 'https:' && !url.port && HOSTS.has(url.hostname);
};

/**
 * The messages of one export that have a file: which row it is (1 = the header), when, which kind, the
 * file's own name and its link. The link is what the CRM keeps with the imported message.
 */
export function filesIn(csv) {
  const reader = createCsvReader();
  const [first, ...rows] = [...reader.push(csv), ...reader.end()];
  const { columns } = readHeader(first.cells);
  return rows.flatMap(({ number, cells }) => {
    const message = cells[columns.message] ?? '';
    const packed = unpackMessage(message);
    const found = packed ? [packed] : cleanMessage(message).files;
    return found
      .filter((file) => file.url && ours(file.url))
      .map((file) => ({
        row: number,
        date: cells[columns.date] ?? '',
        category: cells[columns.category] ?? '',
        name: file.name ?? '',
        link: file.url,
      }));
  });
}

/** The file links of one export, each once. */
export const linksIn = (csv) => [...new Set(filesIn(csv).map((file) => file.link))];

/** A name from the link's own checksum: the same link always gives the same file. */
export const fileNameFor = (link) => {
  const extension = /\.[a-z\d]{1,5}$/i.exec(new URL(link).pathname)?.[0].toLowerCase() ?? '';
  return `${createHash('sha256').update(link).digest('hex').slice(0, 32)}${extension}`;
};

async function download(link) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(link, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.status === 403 || response.status === 404) return { problem: 'no longer available' };
      if (!response.ok) throw new Error(`status ${response.status}`);
      if (Number(response.headers.get('content-length')) > MAX_BYTES) return { problem: 'too big' };
      const bytes = Buffer.from(await response.arrayBuffer());
      return bytes.length > MAX_BYTES ? { problem: 'too big' } : { bytes };
    } catch (error) {
      if (attempt === TRIES) return { problem: `failed: ${error.message}` };
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}

const cell = (value) => (/[",\r\n]/.test(value) ? `"${String(value).replaceAll('"', '""')}"` : value);

/** messages.csv: which message of which export each file belongs to. `files` come from filesIn(). */
export async function saveMapping(files, folder) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const lines = files.map(({ source, row, date, category, name, link }) =>
    [source, row, date, category, name, fileNameFor(link), link].map(cell).join(','),
  );
  await writeFile(
    path.join(folder, 'messages.csv'),
    `export,row,date,category,original name,file,link\n${lines.join('\n')}\n`,
    { mode: 0o600 },
  );
}

/** Downloads what isn't there yet and writes manifest.csv. Returns the counts. */
export async function saveAll(links, folder) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const counts = { saved: 0, already: 0, missing: 0, bytes: 0 };
  const lines = new Array(links.length);
  let next = 0;
  const worker = async () => {
    while (next < links.length) {
      const index = next++;
      const link = links[index];
      const name = fileNameFor(link);
      const target = path.join(folder, name);
      const there = existsSync(target);
      const { bytes, problem } = there ? { bytes: await readFile(target) } : await download(link);
      if (bytes) {
        if (!there) {
          // Renamed when complete, so a cut-off download never counts as saved.
          await writeFile(`${target}.part`, bytes, { mode: 0o600 });
          await rename(`${target}.part`, target);
        }
        counts[there ? 'already' : 'saved'] += 1;
        counts.bytes += bytes.length;
      } else counts.missing += 1;
      const checksum = bytes ? createHash('sha256').update(bytes).digest('hex') : '';
      lines[index] = [link, bytes ? name : '', bytes?.length ?? '', checksum, problem ?? 'saved'].join(',');
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  await writeFile(path.join(folder, 'manifest.csv'), `link,file,bytes,sha256,result\n${lines.join('\n')}\n`, {
    mode: 0o600,
  });
  return counts;
}

async function main([source, flag, folder]) {
  if (!source || (flag && (flag !== '--save' || !folder))) {
    console.error('Usage: node scripts/whatsapp-history-media.js <folder with CSVs> [--save <new folder>]');
    process.exit(1);
  }
  const files = [];
  for (const name of (await readdir(source)).filter((file) => /\.csv$/i.test(file)).sort()) {
    const found = filesIn(await readFile(path.join(source, name), 'utf8'));
    files.push(...found.map((file) => ({ ...file, source: name })));
    console.log(`${name}: ${found.length} files`);
  }
  const links = new Set(files.map((file) => file.link));
  console.log(`${links.size} different files`);
  if (!folder) return console.log('Nothing was downloaded. Add --save <new folder> to keep copies.');
  await saveMapping(files, folder);
  const counts = await saveAll([...links], folder);
  return console.log(
    `${counts.saved} saved, ${counts.already} already there, ${counts.missing} not available, ${Math.round(counts.bytes / 1024 / 1024)} MB. See manifest.csv.`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2));
