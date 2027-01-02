/** The copy of ConvertWay's files (scripts/whatsapp-history-media.js). Nothing is really fetched. */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { filesIn, linksIn, saveAll, saveMapping } from '../scripts/whatsapp-history-media.js';
import { copyNameFor as fileNameFor } from '#modules/whatsapp/history/history.text.js';

const HOST = 'https://convertway-378311506727.s3.ap-south-1.amazonaws.com/conversation/user-media/';
const folder = await mkdtemp(path.join(tmpdir(), 'wa-media-'));
after(async () => {
  mock.restoreAll();
  await rm(folder, { recursive: true });
});

describe('Keeping ConvertWay’s files', () => {
  it('finds only ConvertWay’s own files, each once', () => {
    const json = (url) => `"{""type"":""image"",""media_url"":""${url}"",""text"":""""}"`;
    const rows = [
      json(`${HOST}1.jpeg`),
      json(`${HOST}1.jpeg`),
      `${HOST}2.pdf`,
      json('https://evil.example.com/3.jpeg'),
      json(`${HOST.replace('https', 'http')}4.jpeg`),
      'https://convertway-378311506727.s3.ap-south-1.amazonaws.com.evil.example.com/5.jpeg',
      'look https://spam.example.com/win.jpg',
    ].map((message) => `whatsapp,${message},919876500001,2026-12-24 19:57:01,sent,India,chat,`);
    const csv = `Message type,Message,Sent to,Date,Status,Country,Category,Replied By\n${rows.join('\n')}\n`;
    assert.deepEqual(linksIn(csv), [`${HOST}1.jpeg`, `${HOST}2.pdf`]);
  });

  it('keeps which message each file belongs to, also when two messages share one', async () => {
    const message = `"{""type"":""document"",""media_url"":""${HOST}1.pdf"",""filename"":""Price, list.pdf""}"`;
    const row = (time) => `whatsapp,${message},919876500001,${time},sent,India,chat,`;
    const csv = `Message type,Message,Sent to,Date,Status,Country,Category,Replied By\n${row('2026-12-24 19:57:01')}\nwhatsapp,hello,919876500001,2026-12-24 19:56:00,sent,India,chat,\n${row('2026-12-24 19:55:00')}\n`;
    const files = filesIn(csv).map((file) => ({ ...file, source: 'a.csv' }));
    assert.deepEqual(
      files.map(({ row: number, date }) => [number, date]),
      [
        [2, '2026-12-24 19:57:01'],
        [4, '2026-12-24 19:55:00'],
      ],
    );
    const target = path.join(folder, 'mapping');
    await saveMapping(files, target);
    const saved = await readFile(path.join(target, 'messages.csv'), 'utf8');
    assert.equal(saved.trim().split('\n').length, 3);
    assert.ok(saved.includes(fileNameFor(`${HOST}1.pdf`)) && saved.includes(`${HOST}1.pdf`));
    assert.doesNotMatch(saved, /919876500001/);
    await rm(target, { recursive: true });
  });

  it('saves what opens, reports what doesn’t, and only fetches what is missing the next time', async () => {
    const asked = [];
    mock.method(globalThis, 'fetch', async (link, options) => {
      asked.push(link);
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers, undefined);
      return link.endsWith('gone.jpeg') ? new Response('', { status: 403 }) : new Response('made-up bytes');
    });
    const links = [`${HOST}1.jpeg`, `${HOST}gone.jpeg`];
    assert.deepEqual(await saveAll(links, folder), { saved: 1, already: 0, missing: 1, bytes: 13 });
    const name = fileNameFor(links[0]);
    assert.deepEqual((await readdir(folder)).sort(), [name, 'manifest.csv'].sort());
    assert.equal((await stat(path.join(folder, name))).mode & 0o777, 0o600);
    assert.match(await readFile(path.join(folder, 'manifest.csv'), 'utf8'), /no longer available/);
    assert.deepEqual(await saveAll(links, folder), { saved: 0, already: 1, missing: 1, bytes: 13 });
    assert.deepEqual(asked, [links[0], links[1], links[1]]);
  });
});
