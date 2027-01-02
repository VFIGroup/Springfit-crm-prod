/**
 * How big and how fast is importing old WhatsApp chats? Made-up export files go through the real
 * upload, dry run, import and rollback on a throwaway local MongoDB. Never touches another database.
 *
 *   node scripts/whatsapp-history-perf.js [messages=500000] [files=15]
 *
 * The mix follows the first verified Springfit export: 2.4 messages per number in a file. The
 * share of campaigns and the length of texts are assumptions; the dry run measures real files.
 */
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

const total = Number(process.argv[2] ?? 500_000);
const files = Number(process.argv[3] ?? 15);
const BRANDS = ['springfit', 'durfi', 'serta', 'simmons', 'amore'];
const MB = 1024 * 1024;

const mongod = await MongoMemoryServer.create({ instance: { storageEngine: 'wiredTiger' } });
Object.assign(process.env, {
  NODE_ENV: 'test',
  MONGODB_URI: mongod.getUri(),
  JWT_ACCESS_SECRET: 'perf-only-secret-that-is-long-enough-1234567890',
  LEAD_DATA_KEY: Buffer.alloc(32, 7).toString('base64'),
  LOG_LEVEL: 'error',
  WHATSAPP_HISTORY_MAX_DB_MB: '100000',
});
const { connectDatabase, disconnectDatabase } = await import('#config/database.js');
const models = await import('#modules/whatsapp/history/history.model.js');
const history = await import('#modules/whatsapp/history/history.service.js');
const { historyPage } = await import('#modules/whatsapp/history/history.store.js');
await connectDatabase();
await Promise.all(
  Object.values(models)
    .filter((model) => model?.init)
    .map((model) => model.init()),
);

const actor = { id: new mongoose.Types.ObjectId().toString(), permissions: new Set() };
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const NAMES = ['Asha', 'Bina', 'Chand', 'Deepa', 'Esha', 'Farah', 'Gita', 'Hari', 'Isha', 'Jai'];
const WORDS =
  'mattress king queen size price delivery offer store pune delhi warranty foam ortho spring soft firm please share today tomorrow order address number call visit'.split(
    ' ',
  );
const words = (count) => Array.from({ length: count }, () => pick(WORDS)).join(' ');
const CAMPAIGN = (name) =>
  `<p>Hi <b>${name}</b>,</p><p>The Great Sleep Festival is here! 🎉 Flat 40% off on all orthopaedic mattresses, free pillows worth ₹2,999 and no-cost EMI on every order.</p><p>✅ 10-year warranty<br>✅ Free delivery in 48 hours<br>✅ 100-night trial</p><p>Offer ends this Sunday. Shop now: https://example.com/festival?c=${name}</p><p>Reply STOP to opt out</p>`;
const pad = (value) => String(value).padStart(2, '0');
const start = Date.now() - 90 * 86_400_000;

function makeFile(index, rows) {
  const people = Math.round(rows / 2.43);
  const third = index % 3;
  const lines = ['"Message type","Message","Sent to","Date","Status","Country","Category","Replied By"'];
  for (let i = 0; i < rows; i += 1) {
    const at = new Date(start + (third * 30 + (i / rows) * 30) * 86_400_000);
    const date = `${pad(at.getUTCDate())}/${pad(at.getUTCMonth() + 1)}/${at.getUTCFullYear()} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}`;
    const roll = Math.random();
    // Half of a month's people were there the month before.
    const phone = `919${String(
      (Math.floor(index / 3) * 10 + third * 0.5) * 1_000_000 +
        Math.floor(Math.random() * people) * (1_000_000 / people),
    )
      .split('.')[0]
      .padStart(9, '0')}`;
    const [category, text, by] =
      roll < 0.5
        ? ['campaign', CAMPAIGN(pick(NAMES)), '']
        : roll < 0.7
          ? ['custom_flow', `Hi ${pick(NAMES)}, thank you for contacting us. ${words(20)}`, '']
          : roll < 0.85
            ? ['whatsapp_chat_incoming', words(6), '']
            : ['whatsapp_chat_outgoing', words(18), 'Anita Rao'];
    lines.push(
      ['text', text, phone, date, 'delivered', 'India', category, by].map((cell) => `"${cell}"`).join(','),
    );
  }
  return Buffer.from(lines.join('\r\n'));
}

const size = async () => {
  await mongoose.connection.db.admin().command({ fsync: 1 }); // index sizes are 0 until written to disk
  const stats = await mongoose.connection.db.command({ dbStats: 1 });
  return { data: stats.dataSize / MB, index: stats.indexSize / MB };
};
const show = (value) => value.toFixed(1);

const empty = await size();
let [checkMs, importMs, imported, estimate, csvMb, peak] = [0, 0, 0, 0, 0, 0];
const ids = [];
for (let index = 0; index < files; index += 1) {
  const file = makeFile(index, Math.round(total / files));
  csvMb += file.length / MB;
  const brand = BRANDS[Math.floor(index / 3) % 5];
  const created = await history.createImport(
    actor,
    { brand, fileName: `f${index}.csv`, size: file.length, timezone: 'UTC', dateOrder: 'day_first' },
    {},
  );
  const { id } = created.import;
  for (let part = 0; part < created.parts; part += 1) {
    await history.addPart(id, part, file.subarray(part * created.partBytes, (part + 1) * created.partBytes));
  }
  let began = Date.now();
  const checked = await history.checkImport(id, {});
  checkMs += Date.now() - began;
  if (checked.import.status !== 'ready') throw new Error(checked.import.error);
  estimate += checked.import.check.storageMb;
  began = Date.now();
  const done = await history.startImport(actor, id, { confirmWarnings: true }, {});
  importMs += Date.now() - began;
  if (done.import.status !== 'completed') throw new Error(done.import.error);
  imported += done.import.result.imported;
  ids.push(id);
  peak = Math.max(peak, process.memoryUsage().rss / MB);
  console.log(`file ${index + 1}/${files}: ${done.import.result.imported} imported`);
}
const full = await size();
const chats = await models.HistoryChat.countDocuments();
console.log(`\n${imported} messages, ${chats} chats, ${show(csvMb)} MB of CSV`);
console.log(
  `stored: data ${show(full.data - empty.data)} MB + indexes ${show(full.index - empty.index)} MB = ${show(full.data + full.index - empty.data - empty.index)} MB (dry runs said ${show(estimate)})`,
);
for (const name of ['HistoryMessage', 'HistoryChat']) {
  const [stats] = await models[name].aggregate([{ $collStats: { storageStats: {} } }]);
  const { count, size: bytes, indexSizes } = stats.storageStats;
  console.log(
    `  ${name}: ${Math.round(bytes / count)} B each + indexes ${Object.entries(indexSizes)
      .map(([key, value]) => `${key} ${Math.round(value / count)} B`)
      .join(', ')}`,
  );
}
console.log(
  `dry runs ${show(checkMs / 1000)} s, imports ${show(importMs / 1000)} s (no pacing), memory up to ${Math.round(peak)} MB`,
);

const times = [];
for (const chat of await models.HistoryChat.aggregate([{ $sample: { size: 300 } }])) {
  const began = performance.now();
  await historyPage({ brand: chat.brand, phoneHash: chat.phoneHash }, { limit: 41 });
  times.push(performance.now() - began);
}
times.sort((a, b) => a - b);
console.log(
  `opening a chat's history: median ${times[150].toFixed(2)} ms, slowest of 300 ${times.at(-1).toFixed(2)} ms`,
);

const began = Date.now();
const back = await history.rollBackImport(actor, ids[0], {});
console.log(
  `rolling back one file: ${back.import.removed} messages in ${show((Date.now() - began) / 1000)} s`,
);
await disconnectDatabase();
await mongod.stop();
