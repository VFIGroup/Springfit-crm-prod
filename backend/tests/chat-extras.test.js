import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

let server;
let asha;
let ravi;
let meera;
let outsider;

const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const clientId = () => `c-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const idOf = (who) => String(who.user._id);

async function direct(from, to) {
  const res = await from.api.post('/chat/conversations/direct', { userId: idOf(to) });
  return res.body.data.conversation;
}
async function group(from, name, others) {
  const res = await from.api.post('/chat/conversations/group', { name, memberIds: others.map(idOf) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.conversation;
}
async function send(who, conversationId, body = {}) {
  const res = await who.api.post(`/chat/conversations/${conversationId}/messages`, {
    text: 'Hello team',
    clientId: clientId(),
    ...body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.message;
}
const unread = async (who) => (await who.api.get('/chat/unread')).body.data;

before(async () => {
  server = await startTestServer();
  asha = await server.signedIn({ name: 'Asha Demo' });
  ravi = await server.signedIn({ name: 'Ravi Demo' });
  meera = await server.signedIn({ name: 'Meera Demo' });
  outsider = await server.signedIn({ name: 'Olga Outsider' });
});
after(() => server.stop());

describe('search in a chat', () => {
  it('finds messages by text, newest first, ignoring deleted ones, for members only', async () => {
    const chat = await direct(asha, ravi);
    const first = await send(asha, chat.id, { text: 'Dealer visit on Monday (Delhi)' });
    await send(ravi, chat.id, { text: 'Nothing to see here' });
    const gone = await send(ravi, chat.id, { text: 'dealer visit cancelled' });
    await send(asha, chat.id, { text: 'Visit report done' });
    await ravi.api.delete(`/chat/messages/${gone.id}`);

    const res = await asha.api.get(`/chat/conversations/${chat.id}/search?q=dealer visit`);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.data.messages.map((m) => m.id),
      [first.id],
    );
    // Special characters are plain text, not patterns.
    const odd = await asha.api.get(
      `/chat/conversations/${chat.id}/search?q=${encodeURIComponent('(Delhi)')}`,
    );
    assert.equal(odd.body.data.messages.length, 1);
    const wild = await asha.api.get(`/chat/conversations/${chat.id}/search?q=${encodeURIComponent('.*')}`);
    assert.equal(wild.body.data.messages.length, 0);

    assert.equal((await asha.api.get(`/chat/conversations/${chat.id}/search?q=a`)).status, 400);
    assert.equal((await outsider.api.get(`/chat/conversations/${chat.id}/search?q=dealer`)).status, 404);
  });
});

describe('pinned messages', () => {
  it('lets members pin and unpin, tells the chat, and lists pins newest first', async () => {
    const chat = await direct(asha, ravi);
    const a = await send(asha, chat.id, { text: 'Price list v3' });
    const b = await send(ravi, chat.id, { text: 'Showroom address' });

    const pinned = await ravi.api.patch(`/chat/messages/${a.id}/pin`, { pinned: true });
    assert.equal(pinned.status, 200);
    assert.equal(pinned.body.data.message.pinned, true);
    await asha.api.patch(`/chat/messages/${b.id}/pin`, { pinned: true });

    const list = await asha.api.get(`/chat/conversations/${chat.id}/pinned`);
    assert.deepEqual(
      list.body.data.messages.map((m) => m.id),
      [b.id, a.id],
    );
    const history = await asha.api.get(`/chat/conversations/${chat.id}/messages?limit=60`);
    assert.ok(history.body.data.messages.some((m) => m.kind === 'system' && /pinned a message/.test(m.text)));

    const off = await asha.api.patch(`/chat/messages/${a.id}/pin`, { pinned: false });
    assert.equal(off.body.data.message.pinned, false);
    assert.equal((await asha.api.get(`/chat/conversations/${chat.id}/pinned`)).body.data.messages.length, 1);
    assert.equal((await outsider.api.patch(`/chat/messages/${b.id}/pin`, { pinned: false })).status, 404);
  });

  it('stops at 10 pins and will not pin deleted messages', async () => {
    const chat = await direct(asha, meera);
    for (let i = 0; i < 10; i += 1) {
      const m = await send(asha, chat.id, { text: `Note ${i}` });
      assert.equal((await asha.api.patch(`/chat/messages/${m.id}/pin`, { pinned: true })).status, 200);
    }
    const extra = await send(asha, chat.id, { text: 'One more' });
    const full = await asha.api.patch(`/chat/messages/${extra.id}/pin`, { pinned: true });
    assert.equal(full.status, 400);
    assert.equal(full.body.error?.code ?? full.body.code, 'CHAT_TOO_MANY_PINS');

    await asha.api.delete(`/chat/messages/${extra.id}`);
    assert.equal((await asha.api.patch(`/chat/messages/${extra.id}/pin`, { pinned: true })).status, 400);
  });
});

describe('forwarding', () => {
  it('copies the text and files into other chats, marked as forwarded', async () => {
    const source = await direct(asha, ravi);
    const target = await direct(asha, meera);
    const up = await request(server.app)
      .post(`${API}/chat/conversations/${source.id}/files?name=site.jpg`)
      .set('Authorization', `Bearer ${asha.accessToken}`)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg());
    const original = await send(ravi, source.id, { text: 'Site photo' });
    const withFile = await send(asha, source.id, { text: 'Look at this', fileIds: [up.body.data.file.id] });

    const res = await asha.api.post(`/chat/messages/${withFile.id}/forward`, {
      conversationIds: [target.id],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const [copy] = res.body.data.messages;
    assert.equal(copy.text, 'Look at this');
    assert.equal(copy.forwarded, true);
    assert.equal(copy.conversationId, target.id);
    assert.equal(copy.attachments.length, 1);
    assert.equal(copy.attachments[0].mime, 'image/jpeg');
    assert.equal(copy.replyTo, null);

    // The new chat's members can open their copy of the file; the original chat's members only theirs.
    assert.equal((await meera.api.get(`/chat/files/${copy.attachments[0].id}`)).status, 200);
    assert.equal((await ravi.api.get(`/chat/files/${copy.attachments[0].id}`)).status, 404);

    // A message from someone else can be forwarded too.
    assert.equal(
      (await asha.api.post(`/chat/messages/${original.id}/forward`, { conversationIds: [target.id] })).status,
      201,
    );
  });

  it('is all or nothing, members only, and refuses deleted or system messages', async () => {
    const chat = await direct(asha, ravi);
    const other = await direct(ravi, meera); // asha is not in it
    const message = await send(asha, chat.id, { text: 'Keep this' });

    const refused = await asha.api.post(`/chat/messages/${message.id}/forward`, {
      conversationIds: [chat.id, other.id],
    });
    assert.equal(refused.status, 404);
    const history = await asha.api.get(`/chat/conversations/${chat.id}/messages?limit=60`);
    assert.equal(history.body.data.messages.filter((m) => m.forwarded).length, 0, 'nothing was sent');

    assert.equal(
      (await outsider.api.post(`/chat/messages/${message.id}/forward`, { conversationIds: [chat.id] }))
        .status,
      404,
    );
    assert.equal(
      (await asha.api.post(`/chat/messages/${message.id}/forward`, { conversationIds: [] })).status,
      400,
    );

    await asha.api.delete(`/chat/messages/${message.id}`);
    assert.equal(
      (await asha.api.post(`/chat/messages/${message.id}/forward`, { conversationIds: [chat.id] })).status,
      400,
    );

    const team = await group(asha, 'Forward group', [ravi, meera]);
    const system = (await asha.api.get(`/chat/conversations/${team.id}/messages`)).body.data.messages.find(
      (m) => m.kind === 'system',
    );
    assert.equal(
      (await asha.api.post(`/chat/messages/${system.id}/forward`, { conversationIds: [chat.id] })).status,
      400,
    );
  });
});

describe('mentions', () => {
  it('keeps only other members, shows names, and flags the chat for the person tagged', async () => {
    const team = await group(asha, 'Mention group', [ravi, meera]);
    const message = await send(asha, team.id, {
      text: 'Please check @Ravi Demo',
      mentions: [idOf(ravi), idOf(asha), idOf(outsider)],
    });
    assert.deepEqual(message.mentions, [{ id: idOf(ravi), name: 'Ravi Demo' }]);

    const mine = (await ravi.api.get('/chat/conversations')).body.data.conversations.find(
      (c) => c.id === team.id,
    );
    assert.equal(mine.unread, 1);
    assert.equal(mine.mentions, 1);
    const others = (await meera.api.get('/chat/conversations')).body.data.conversations.find(
      (c) => c.id === team.id,
    );
    assert.equal(others.mentions, 0);
  });

  it('breaks through mute for the person tagged, and only then', async () => {
    const team = await group(asha, 'Quiet group', [ravi, meera]);
    await ravi.api.patch(`/chat/conversations/${team.id}/me`, { muted: true });
    const before = (await unread(ravi)).messages;

    await send(asha, team.id, { text: 'No tag here' });
    assert.equal((await unread(ravi)).messages, before, 'muted chat stays quiet');

    await send(asha, team.id, { text: 'Ravi, urgent', mentions: [idOf(ravi)] });
    assert.equal((await unread(ravi)).messages, before + 1, 'only the tagged message counts');

    await ravi.api.post(`/chat/conversations/${team.id}/read`);
    assert.equal((await unread(ravi)).messages, before);
  });

  it('does not show tags on a deleted message', async () => {
    const team = await group(asha, 'Delete tag group', [ravi, meera]);
    const message = await send(asha, team.id, { text: '@Meera Demo hi', mentions: [idOf(meera)] });
    const res = await asha.api.delete(`/chat/messages/${message.id}`);
    assert.deepEqual(res.body.data.message.mentions, []);
    // The chat can say who removed it.
    assert.equal(res.body.data.message.deletedBy.name, 'Asha Demo');
    assert.equal(res.body.data.message.deleted, true);
  });
});

describe('message info', () => {
  it('shows who has seen a message, only to its sender', async () => {
    const team = await group(asha, 'Info group', [ravi, meera]);
    const message = await send(asha, team.id, { text: 'Read me' });

    let info = await asha.api.get(`/chat/messages/${message.id}/info`);
    assert.equal(info.status, 200);
    assert.equal(info.body.data.seen.length, 0);
    assert.deepEqual(info.body.data.notYet.map((p) => p.name).sort(), ['Meera Demo', 'Ravi Demo']);

    await ravi.api.post(`/chat/conversations/${team.id}/read`);
    info = await asha.api.get(`/chat/messages/${message.id}/info`);
    assert.deepEqual(
      info.body.data.seen.map((p) => p.name),
      ['Ravi Demo'],
    );
    assert.deepEqual(
      info.body.data.notYet.map((p) => p.name),
      ['Meera Demo'],
    );

    assert.equal((await ravi.api.get(`/chat/messages/${message.id}/info`)).status, 403);
    assert.equal((await outsider.api.get(`/chat/messages/${message.id}/info`)).status, 404);
  });
});
