/**
 * Reading ConvertWay chat exports: broken characters, HTML, CSV in pieces, dates and phone numbers.
 * Pure functions, made-up data.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createCsvReader,
  CsvError,
  detectEncoding,
  readHeader,
} from '../src/modules/whatsapp/history/history.csv.js';
import {
  cleanMessage,
  comparableText,
  linkExpiry,
  repairEncoding,
  safeUrl,
} from '../src/modules/whatsapp/history/history.text.js';

process.env.LEAD_DATA_KEY ??= Buffer.alloc(32, 7).toString('base64');
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:1/test';
process.env.JWT_ACCESS_SECRET ??= 'test-only-secret-that-is-long-enough-1234567890';
process.env.NODE_ENV = 'test';
const { countryCode, readDate, readPhone, readRow, readStatus, toInstant } =
  await import('../src/modules/whatsapp/history/history.rows.js');

/** What a program shows when it reads UTF-8 as Windows-1252. */
const garble = (text, encoding = 'windows-1252') =>
  new TextDecoder(encoding).decode(new TextEncoder().encode(text));

describe('Broken characters', () => {
  it('repairs emoji, quotes, Hindi and currency', () => {
    for (const text of ['Hello 😊🙏🏽 नमस्ते', 'It’s “great” – really…', '₹25,999 only', '👨‍👩‍👧 family', 'café']) {
      const { text: fixed, repaired, broken } = repairEncoding(garble(text));
      assert.equal(fixed, text);
      assert.equal(repaired, true);
      assert.equal(broken, false);
    }
  });

  it('repairs text that was broken twice, and only the broken part of mixed text', () => {
    assert.equal(repairEncoding(garble(garble('Thanks 🎉'))).text, 'Thanks 🎉');
    assert.equal(repairEncoding(`ठीक है ${garble('👍')}`).text, 'ठीक है 👍');
  });

  it('leaves correct text alone', () => {
    for (const text of ['Hello 😊', 'नमस्ते', 'café, naïve, Ünal', '₹500', 'a – b', '5 £ ½ °C', 'Â']) {
      assert.deepEqual(repairEncoding(text), { text, repaired: false, broken: false });
    }
  });

  it('says when characters were already lost', () => {
    assert.equal(repairEncoding('Hi ðŸ').broken, true);
    assert.equal(repairEncoding('Hi \ufffd').broken, true);
  });
});

describe('HTML messages', () => {
  const text = (html) => cleanMessage(html).text;

  it('turns formatting into WhatsApp marks and line breaks', () => {
    assert.equal(
      text('<p>Hi <b>Asha</b>,</p><p>Your <i>order</i> is <s>late</s> ready</p>'),
      'Hi *Asha*,\nYour _order_ is ~late~ ready',
    );
    assert.equal(text('Line 1<br>Line 2<br/>\nLine 3'), 'Line 1\nLine 2\nLine 3');
    assert.equal(text('<ul><li>King</li><li>Queen</li></ul>'), '• King\n• Queen');
    assert.equal(text('<b> Sale </b>now'), ' *Sale* now'.trim());
    assert.equal(text('<strong>One<br>Two</strong>'), '*One*\n*Two*');
    assert.equal(text('<div><span style="color:red">Plain</span></div>'), 'Plain');
  });

  it('keeps links with their address and decodes entities once', () => {
    assert.equal(
      text('<a href="https://example.com/offer?a=1&amp;b=2">See offer</a>'),
      'See offer (https://example.com/offer?a=1&b=2)',
    );
    assert.equal(text('<a href="https://example.com">https://example.com</a>'), 'https://example.com');
    assert.equal(text('Tom &amp; Jerry &#128522; &nbsp;ok'), 'Tom & Jerry 😊  ok');
    assert.equal(text('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
  });

  it('never returns anything executable', () => {
    assert.equal(text('Hi<script>alert(1)</script> there<style>p{}</style>'), 'Hi there');
    assert.equal(text('<a href="javascript:alert(1)">Click</a>'), 'Click');
    const image = cleanMessage('<img src="javascript:alert(1)" onerror="alert(1)">ok');
    assert.deepEqual([image.text, image.files], ['ok', []]);
    assert.equal(safeUrl('data:text/html,x'), null);
    assert.equal(safeUrl('https://user:pass@example.com/a'), null);
  });

  it('leaves text that only looks like HTML', () => {
    for (const plain of ['5 < 6 and 7 > 2', 'I <3 it', 'Dear <name>, hello', 'a<b', '<<>>', 'size <72x78>']) {
      assert.equal(text(plain), plain);
    }
  });

  it('survives unclosed and wrongly nested tags', () => {
    assert.equal(text('<b>Bold <i>both</b> after'), '*Bold _both_* after');
    assert.equal(text('<b>never closed'), '*never closed*');
    const started = Date.now();
    text('<a "'.repeat(16_000));
    assert.ok(Date.now() - started < 2000, 'no runaway matching');
  });
});

describe('Files in messages', () => {
  it('finds pictures, file links and lone links, each once', () => {
    const image = cleanMessage('<img src="https://cdn.example.com/a.jpg"><br>Nice');
    assert.deepEqual(image.files, [{ kind: 'image', url: 'https://cdn.example.com/a.jpg' }]);
    assert.equal(image.text, 'Nice');
    assert.deepEqual(cleanMessage('https://cdn.example.com/b.pdf').files, [
      { kind: 'document', url: 'https://cdn.example.com/b.pdf' },
    ]);
    assert.deepEqual(cleanMessage('https://cdn.example.com/x?id=1', 'image').files, [
      { kind: 'image', url: 'https://cdn.example.com/x?id=1' },
    ]);
    // An ordinary link stays in the text.
    const link = cleanMessage('See https://example.com/mattress');
    assert.deepEqual([link.text, link.files], ['See https://example.com/mattress', []]);
    assert.equal(
      cleanMessage('<img class="emoji" alt="😊" src="https://cdn.example.com/1f60a.png"> hi').text,
      '😊 hi',
    );
  });

  it('reads from the link whether it expires', () => {
    const s3 = linkExpiry(
      'https://b.s3.amazonaws.com/a.jpg?X-Amz-Date=20261227T083000Z&X-Amz-Expires=3600&X-Amz-Signature=x',
    );
    assert.equal(s3.expiry, 'signed');
    assert.equal(s3.expiresAt.toISOString(), '2026-12-27T09:30:00.000Z');
    assert.equal(
      linkExpiry('https://d1.cloudfront.net/a.jpg?Expires=1798000000&Signature=x').expiry,
      'signed',
    );
    assert.equal(
      linkExpiry('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1').expiry,
      'meta',
    );
    assert.equal(linkExpiry('https://cdn.example.com/a.jpg').expiry, 'none');
  });
});

describe('Comparing texts', () => {
  it('ignores formatting, punctuation and broken emoji, not words', () => {
    assert.equal(comparableText('*Hi* there! 😊'), comparableText('hi  there'));
    assert.notEqual(comparableText('King'), comparableText('Queen'));
    assert.equal(comparableText('👍'), '👍');
    assert.notEqual(comparableText('की'), comparableText('का'));
  });
});

describe('CSV', () => {
  const read = (text, size = text.length) => {
    const reader = createCsvReader();
    const rows = [];
    for (let i = 0; i < text.length; i += size) rows.push(...reader.push(text.slice(i, i + size)));
    return [...rows, ...reader.end()];
  };

  it('reads quotes, commas and line breaks the same whatever the pieces', () => {
    const csv = '\ufeffa,b\r\n"one, ""two""\nthree",4\r\n\r\n5 "x" 6,"" \n"last",';
    const whole = read(csv);
    assert.deepEqual(
      whole.map((row) => row.cells),
      [
        ['a', 'b'],
        ['one, "two"\nthree', '4'],
        ['5 "x" 6', ' '],
        ['last', ''],
      ],
    );
    assert.deepEqual(
      whole.map((row) => row.number),
      [1, 2, 4, 5],
    );
    for (const size of [1, 2, 3, 7]) assert.deepEqual(read(csv, size), whole);
  });

  it('finds the separator', () => {
    assert.deepEqual(read('a;b\n1;2,5\n')[1].cells, ['1', '2,5']);
    assert.deepEqual(read('a\tb\n1\t2\n')[1].cells, ['1', '2']);
  });

  it('refuses a file with a quote that never closes', () => {
    assert.throws(
      () => read('a,b\n1,"open\n2,3\n'),
      (error) => error instanceof CsvError && /row 2/.test(error.message),
    );
  });

  it('knows the export’s columns, and says when it is another file', () => {
    const { columns } = readHeader([
      'Message type',
      'Message',
      'Sent to',
      'Date',
      'Status',
      'Country',
      'Category',
      'Replied By',
    ]);
    assert.deepEqual(columns, {
      type: 0,
      message: 1,
      phone: 2,
      date: 3,
      status: 4,
      country: 5,
      category: 6,
      repliedBy: 7,
    });
    assert.throws(() => readHeader(['Name', 'Email']), /Message/);
  });

  it('tells encodings apart', () => {
    assert.equal(detectEncoding(Buffer.from('\ufeffabc', 'utf16le')), 'utf-16le');
    assert.equal(detectEncoding(Buffer.from('Message type,Message,Sent to', 'utf16le')), 'utf-16le');
    assert.equal(detectEncoding(Buffer.from('Message type,Message,Sent to')), 'utf-8');
  });
});

describe('Dates', () => {
  const at = (value, dateOrder = 'day_first', timezone = 'Asia/Kolkata') =>
    toInstant(readDate(value), { dateOrder, timezone })?.toISOString() ?? null;

  it('reads the usual ways of writing them, in Indian time', () => {
    for (const value of [
      '2026-12-27 14:05:11',
      '27/12/2026, 14:05:11',
      '27-12-2026 02:05:11 PM',
      '27 Dec 2026 14:05:11',
      'Dec 27, 2026, 2:05:11\u202fPM',
      'Sunday, December 27, 2026 at 2:05:11 PM',
      '2026-12-27T08:35:11Z',
      '2026-12-27T08:35:11.000Z',
      '2026-12-27T14:05:11+05:30',
      'Sun Dec 27 2026 14:05:11 GMT+0530 (India Standard Time)',
      '14:05:11 27/12/2026',
      '1798360511',
      '1798360511000',
    ]) {
      assert.equal(at(value), '2026-12-27T08:35:11.000Z', value);
    }
    assert.equal(at('27/12/2026 14:05', 'day_first', 'UTC'), '2026-12-27T14:05:00.000Z');
    assert.equal(at('05/11/2026 00:30', 'month_first'), '2026-05-10T19:00:00.000Z');
    assert.equal(at('12/05/2026 12:10 AM', 'day_first', 'UTC'), '2026-05-12T00:10:00.000Z');
  });

  it('refuses impossible ones instead of guessing', () => {
    for (const value of [
      '31/02/2026 10:00',
      '27/12/2026 25:00',
      '13:00 PM 1/1/2026',
      'yesterday',
      '',
      '45000.5',
    ]) {
      assert.equal(at(value), null, value);
    }
    assert.equal(at('27/12/2026 10:00', 'month_first'), null);
  });
});

describe('Rows', () => {
  const header = readHeader([
    'Message type',
    'Message',
    'Sent to',
    'Date',
    'Status',
    'Country',
    'Category',
    'Replied By',
  ]);
  const settings = { dateOrder: 'day_first', timezone: 'Asia/Kolkata', now: Date.UTC(2027, 0, 2) };
  const row = (change = {}) => {
    const cells = {
      type: 'text',
      message: 'Hello',
      phone: '919876500001',
      date: '27/12/2026 10:00:00',
      status: 'delivered',
      country: 'India',
      category: 'whatsapp_chat_outgoing',
      by: 'Anita',
      ...change,
    };
    return readRow(
      [
        cells.type,
        cells.message,
        cells.phone,
        cells.date,
        cells.status,
        cells.country,
        cells.category,
        cells.by,
      ],
      header,
      settings,
    );
  };

  it('reads direction, status and who replied', () => {
    const { message } = row();
    assert.deepEqual(
      [message.e164, message.dir, message.cat, message.status, message.by],
      ['+919876500001', 'out', 'chat', 'delivered', 'Anita'],
    );
    const incoming = row({ category: 'whatsapp_chat_incoming' }).message;
    assert.deepEqual([incoming.dir, incoming.status, incoming.by], ['in', 'received', '']);
    assert.equal(row({ category: 'campaign', by: 'NA' }).message.cat, 'campaign');
    assert.equal(row({ category: 'custom_flow' }).message.cat, 'flow');
    assert.equal(readStatus('Seen', 'out'), 'read');
    assert.equal(readStatus('expired', 'out'), null);
    // The category is found in either column.
    assert.equal(row({ type: 'campaign', category: 'MARKETING' }).message.category, 'campaign');
  });

  it('explains what is wrong with a row', () => {
    assert.match(row({ phone: '9.19877E+11' }).problem, /spreadsheet/);
    assert.match(row({ phone: '12' }).problem, /valid phone/);
    assert.match(row({ date: '27/12/2026' }).problem, /no time/);
    assert.match(row({ date: '27/12/2027 10:00' }).problem, /future/);
    assert.match(row({ message: '  ' }).problem, /empty/);
    assert.match(row({ category: 'new_kind' }).problem, /"new_kind"/);
    assert.doesNotMatch(row({ category: 'my address is', type: '' }).problem, /address/);
    assert.match(readRow(['text', 'Hello'], header, settings).problem, /2 columns/);
    assert.match(
      readRow(
        ['text', 'Hi', ' there', '919876500001', '27/12/2026 10:00', 'sent', 'India', 'campaign', 'x'],
        header,
        settings,
      ).problem,
      /9 columns/,
    );
  });

  it('reads numbers with and without a country code', () => {
    for (const value of [
      '919876500001',
      '+91 98765 00001',
      '9876500001',
      "'919876500001",
      'whatsapp:+919876500001',
      '919876500001.0',
    ]) {
      assert.equal(readPhone(value, 'India').e164, '+919876500001', value);
    }
    assert.equal(readPhone('501234567', 'United Arab Emirates').e164, '+971501234567');
    assert.deepEqual(['IN', 'India', '91', '+91', 'IND', ''].map(countryCode), [
      'IN',
      'IN',
      'IN',
      'IN',
      'IN',
      undefined,
    ]);
  });
});

// Made-up messages in the exact shape of ConvertWay's own files (seen on 2027-01-02).
describe('ConvertWay’s own files', () => {
  const COLUMNS = '\ufeff"Message type",Message,"Sent to",Date,Status,Country,Category,"Replied By"\n';
  const FILE = 'https://files.example.com/conversation/user-media/1700000000000';
  const settings = { dateOrder: 'day_first', timezone: 'Asia/Kolkata', withCountryCode: true };
  /** PHP's way: quotes are doubled, except after a backslash. */
  const php = (value) => `"${value.replace(/\\?"/g, (found) => (found === '"' ? '""' : found))}"`;
  const line = (
    message,
    { phone = '919876500001', by = "'-", category = 'whatsapp_chat_incoming', status = 'sent' } = {},
  ) => `whatsapp,${php(message)},${phone},"2026-12-24 19:57:01",${status},India,${category},"${by}"\n`;
  const read = (text, size = text.length) => {
    const reader = createCsvReader();
    const rows = [];
    for (let i = 0; i < text.length; i += size) rows.push(...reader.push(text.slice(i, i + size)));
    rows.push(...reader.end());
    const header = readHeader(rows[0].cells);
    return rows.slice(1).map(({ cells }) => readRow(cells, header, settings));
  };
  const json = (data) => JSON.stringify({ type: 'text', media_url: '', text: '', topic: '', ...data });

  it('reads quotes after a backslash, wherever the file is cut into pieces', () => {
    const caption = 'He said "Growth", then "bye", ok';
    const file =
      COLUMNS +
      line(json({ type: 'image', media_url: `${FILE}.jpeg`, text: caption })) +
      line(json({ type: 'document', media_url: `${FILE}.pdf`, text: 'ends with a "quote"' })) +
      line('plain text with a \\" inch sign') +
      line('the next row');
    for (const size of [file.length, 1, 7]) {
      const rows = read(file, size);
      assert.deepEqual(
        rows.map((row) => row.message?.text),
        [caption, 'ends with a "quote"', 'plain text with a \\" inch sign', 'the next row'],
      );
      assert.equal(rows[0].message.files[0].kind, 'image');
    }
  });

  it('still reads files that double every quote', () => {
    const message = json({ type: 'image', media_url: `${FILE}.jpeg`, text: 'a "b", c "d"' });
    const row = `whatsapp,"${message.replace(/"/g, '""')}",919876500001,"2026-12-24 19:57:01",sent,India,whatsapp_chat_incoming,"'-"\n`;
    const slash = `whatsapp,"ends in a slash\\",919876500001,"2026-12-24 19:57:01",sent,India,whatsapp_chat_incoming,"'-"\n`;
    const [first, second] = read(COLUMNS + row + slash);
    assert.equal(first.message.text, 'a "b", c "d"');
    assert.equal(second.message.text, 'ends in a slash\\');
  });

  it('turns JSON messages into photos, files, places and words', () => {
    const rows = read(
      COLUMNS +
        line(json({ type: 'image', media_url: `${FILE}.jpeg` })) +
        line(
          JSON.stringify({
            type: 'application/pdf',
            media_url: `${FILE}.pdf`,
            original_name: 'Price list (2).pdf',
          }),
          {
            category: 'whatsapp_chat_outgoing',
            by: 'Anita  Rao',
            status: 'Delievered',
          },
        ) +
        line(
          json({ type: 'location', location: { latitude: 28.61, longitude: 77.2, name: 'Made-up store' } }),
        ) +
        line(json({ type: 'unsupported' })) +
        line(json({ type: 'interactive', text: 'Know more\n' })) +
        line(json({ type: 'image', text: 'Qty - 1\nMattress - 999.00 INR\n', products: {} })) +
        line(json({ type: 'sticker', media_url: `${FILE}.webp` })) +
        line(json({ type: 'document', media_url: `${FILE}.bin` })) +
        line('{"not":"theirs"}') +
        line('{"type":"image" broken'),
    ).map((row) => row.message);
    assert.deepEqual(
      rows.map(({ kind, text, files }) => [kind, text, files.map((file) => file.kind).join()]),
      [
        ['image', '', 'image'],
        ['document', '', 'document'],
        ['location', '', ''],
        ['unsupported', '', ''],
        ['text', 'Know more', ''],
        ['text', 'Qty - 1\nMattress - 999.00 INR', ''],
        ['sticker', '', 'image'],
        ['document', '', 'document'],
        ['text', '{"not":"theirs"}', ''],
        ['text', '{"type":"image" broken', ''],
      ],
    );
    assert.equal(rows[1].files[0].name, 'Price list (2).pdf');
    assert.equal(rows[1].status, 'delivered');
    assert.equal(rows[1].by, 'Anita Rao');
    assert.deepEqual(rows[2].location, {
      latitude: 28.61,
      longitude: 77.2,
      name: 'Made-up store',
      address: null,
    });
  });

  it('never keeps an unsafe link from JSON', () => {
    const [{ message }] = read(COLUMNS + line(json({ type: 'image', media_url: 'javascript:alert(1)' })));
    assert.deepEqual(message.files, []);
    assert.equal(message.kind, 'image');
  });

  it("knows the chatbot, and that '- is nobody", () => {
    const [bot, campaign] = read(
      COLUMNS +
        line('Welcome!', { category: 'chat_bot', by: 'Bot', status: 'Read' }) +
        line('<p>Sale</p>', { category: 'campaign' }),
    );
    assert.deepEqual([bot.message.dir, bot.message.cat, bot.message.by], ['out', 'bot', '']);
    assert.deepEqual([campaign.message.dir, campaign.message.by], ['out', '']);
  });

  it('reads 65… as Singapore, not as an Indian mobile, when the file has country codes', () => {
    assert.equal(readPhone('6591234567', 'India', { withCountryCode: true }).e164, '+6591234567');
    assert.equal(readPhone('919876500001', 'India', { withCountryCode: true }).e164, '+919876500001');
    assert.ok(readPhone('9876500001', 'India', { withCountryCode: true }).problem);
    assert.equal(readPhone('9876500001', 'India').e164, '+919876500001');
  });
});
