import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import request from 'supertest';
import { API, startTestServer } from './helpers.js';

let server;
let asha;
let ravi;
let meera;
let outsider;

// A 1x1 JPEG-ish buffer: only the first bytes matter to the file check, the rest is padding.
const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const clientId = () => `c-${Math.random().toString(36).slice(2)}-${Date.now()}`;

async function direct(from, to) {
  const res = await from.api.post('/chat/conversations/direct', { userId: String(to.user._id) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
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

before(async () => {
  server = await startTestServer();
  asha = await server.signedIn({ name: 'Asha Demo' });
  ravi = await server.signedIn({ name: 'Ravi Demo' });
  meera = await server.signedIn({ name: 'Meera Demo' });
  outsider = await server.signedIn({ name: 'Olga Outsider' });
});
after(() => server.stop());

describe('people and direct chats', () => {
  it('lists colleagues without email or phone, and filters by name', async () => {
    const res = await asha.api.get('/chat/people?q=ravi');
    assert.equal(res.status, 200);
    const [person] = res.body.data.people;
    assert.equal(person.name, 'Ravi Demo');
    assert.deepEqual(Object.keys(person).sort(), ['id', 'name', 'online', 'team']);
    const all = await asha.api.get('/chat/people');
    assert.ok(!all.body.data.people.some((p) => p.id === String(asha.user._id)), 'not yourself');
  });

  it('opens one direct chat per pair, from either side', async () => {
    const a = await direct(asha, ravi);
    const b = await direct(ravi, asha);
    assert.equal(a.id, b.id);
    assert.equal(a.type, 'direct');
    assert.equal(a.other.name, 'Ravi Demo');
    assert.equal(b.other.name, 'Asha Demo');
    const self = await asha.api.post('/chat/conversations/direct', { userId: String(asha.user._id) });
    assert.equal(self.status, 400);
  });

  it('refuses to start a chat with a deactivated person', async () => {
    const gone = await server.createUser({ name: 'Gone Demo', isActive: false });
    const res = await asha.api.post('/chat/conversations/direct', { userId: String(gone._id) });
    assert.equal(res.status, 404);
  });
});

describe('sending and reading', () => {
  it('delivers a message, counts it unread for the other person, and clears on read', async () => {
    const chat = await direct(asha, ravi);
    const message = await send(asha, chat.id, { text: '  Morning!  ' });
    assert.equal(message.text, 'Morning!');
    assert.equal(message.sender.name, 'Asha Demo');

    const list = await ravi.api.get('/chat/conversations');
    const mine = list.body.data.conversations.find((c) => c.id === chat.id);
    assert.equal(mine.unread, 1);
    assert.equal(mine.lastMessage.preview, 'Morning!');
    const ashaList = await asha.api.get('/chat/conversations');
    assert.equal(
      ashaList.body.data.conversations.find((c) => c.id === chat.id).unread,
      0,
      'own message is read',
    );

    const summary = await ravi.api.get('/chat/unread');
    assert.ok(summary.body.data.messages >= 1);
    const read = await ravi.api.post(`/chat/conversations/${chat.id}/read`);
    assert.equal(read.status, 200);
    const after = await ravi.api.get('/chat/conversations');
    assert.equal(after.body.data.conversations.find((c) => c.id === chat.id).unread, 0);
  });

  it('saves a message once when the browser retries with the same clientId', async () => {
    const chat = await direct(asha, ravi);
    const id = clientId();
    const first = await send(asha, chat.id, { text: 'Only once', clientId: id });
    const second = await send(asha, chat.id, { text: 'Only once', clientId: id });
    assert.equal(first.id, second.id);
    const history = await asha.api.get(`/chat/conversations/${chat.id}/messages?limit=60`);
    assert.equal(history.body.data.messages.filter((m) => m.text === 'Only once').length, 1);
  });

  it('rejects empty messages and pages history with before=', async () => {
    const chat = await direct(asha, meera);
    const empty = await asha.api.post(`/chat/conversations/${chat.id}/messages`, { text: '   ' });
    assert.equal(empty.status, 400);
    for (let i = 1; i <= 5; i += 1) await send(asha, chat.id, { text: `m${i}` });
    const first = await meera.api.get(`/chat/conversations/${chat.id}/messages?limit=3`);
    assert.deepEqual(
      first.body.data.messages.map((m) => m.text),
      ['m3', 'm4', 'm5'],
    );
    assert.equal(first.body.data.hasMore, true);
    const older = await meera.api.get(
      `/chat/conversations/${chat.id}/messages?limit=3&before=${first.body.data.messages[0].id}`,
    );
    assert.deepEqual(
      older.body.data.messages.map((m) => m.text),
      ['m1', 'm2'],
    );
    assert.equal(older.body.data.hasMore, false);
  });

  it('shows replies with the quoted message', async () => {
    const chat = await direct(asha, ravi);
    const original = await send(asha, chat.id, { text: 'Can you call the dealer?' });
    const answer = await send(ravi, chat.id, { text: 'On it', replyTo: original.id });
    assert.equal(answer.replyTo.preview, 'Can you call the dealer?');
    assert.equal(answer.replyTo.sender.name, 'Asha Demo');
  });

  it('keeps strangers out: 404 for every chat route', async () => {
    const chat = await direct(asha, ravi);
    const message = await send(asha, chat.id, { text: 'Private' });
    for (const call of [
      () => outsider.api.get(`/chat/conversations/${chat.id}`),
      () => outsider.api.get(`/chat/conversations/${chat.id}/messages`),
      () => outsider.api.post(`/chat/conversations/${chat.id}/messages`, { text: 'hi' }),
      () => outsider.api.post(`/chat/conversations/${chat.id}/read`),
      () => outsider.api.post(`/chat/conversations/${chat.id}/typing`),
      () => outsider.api.post(`/chat/messages/${message.id}/reactions`, { emoji: '👍' }),
      () => outsider.api.patch(`/chat/messages/${message.id}`, { text: 'x' }),
      () => outsider.api.delete(`/chat/messages/${message.id}`),
    ]) {
      const res = await call();
      assert.equal(res.status, 404, JSON.stringify(res.body));
    }
    const list = await outsider.api.get('/chat/conversations');
    assert.ok(!list.body.data.conversations.some((c) => c.id === chat.id));
  });

  it('needs sign-in', async () => {
    const res = await request(server.app).get(`${API}/chat/conversations`);
    assert.equal(res.status, 401);
  });
});

describe('edit, delete and reactions', () => {
  it('lets only the author edit, and marks the message edited', async () => {
    const chat = await direct(asha, ravi);
    const message = await send(asha, chat.id, { text: 'Typo hear' });
    const other = await ravi.api.patch(`/chat/messages/${message.id}`, { text: 'hijack' });
    assert.equal(other.status, 403);
    const ok = await asha.api.patch(`/chat/messages/${message.id}`, { text: 'Typo here' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.message.text, 'Typo here');
    assert.ok(ok.body.data.message.editedAt);
  });

  it('stops edits after 24 hours', async () => {
    const chat = await direct(asha, ravi);
    const message = await send(asha, chat.id, { text: 'Old one' });
    const { ChatMessage } = await import('#modules/chat/chat.model.js');
    // createdAt can't be changed through the model, so go to the collection.
    await ChatMessage.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(message.id) },
      { $set: { createdAt: new Date(Date.now() - 25 * 3600_000) } },
    );
    const res = await asha.api.patch(`/chat/messages/${message.id}`, { text: 'Too late' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'CHAT_EDIT_WINDOW');
  });

  it('soft-deletes: text is gone for everyone, only the author may delete in a direct chat', async () => {
    const chat = await direct(asha, ravi);
    const message = await send(asha, chat.id, { text: 'Oops wrong chat' });
    const denied = await ravi.api.delete(`/chat/messages/${message.id}`);
    assert.equal(denied.status, 403);
    const ok = await asha.api.delete(`/chat/messages/${message.id}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.message.deleted, true);
    assert.equal(ok.body.data.message.text, '');
    const history = await ravi.api.get(`/chat/conversations/${chat.id}/messages?limit=60`);
    const seen = history.body.data.messages.find((m) => m.id === message.id);
    assert.equal(seen.deleted, true);
    assert.equal(seen.text, '');
  });

  it('toggles reactions per person and rejects non-emoji', async () => {
    const chat = await direct(asha, ravi);
    const message = await send(asha, chat.id, { text: 'Great news' });
    const react = (who, emoji) => who.api.post(`/chat/messages/${message.id}/reactions`, { emoji });

    let res = await react(ravi, '👍');
    assert.deepEqual(res.body.data.message.reactions, [{ emoji: '👍', users: [String(ravi.user._id)] }]);
    res = await react(asha, '👍');
    assert.equal(res.body.data.message.reactions[0].users.length, 2);
    res = await react(ravi, '👍');
    assert.deepEqual(res.body.data.message.reactions, [{ emoji: '👍', users: [String(asha.user._id)] }]);
    res = await react(asha, '👍');
    assert.deepEqual(res.body.data.message.reactions, [], 'removed when nobody is left');
    res = await react(asha, '❤️');
    assert.equal(res.body.data.message.reactions[0].emoji, '❤️');
    res = await react(asha, 'hello');
    assert.equal(res.status, 400);
  });
});

describe('groups', () => {
  let group;

  it('needs a name and at least two other people', async () => {
    const small = await asha.api.post('/chat/conversations/group', {
      name: 'Tiny',
      memberIds: [String(ravi.user._id)],
    });
    assert.equal(small.status, 400);
    const res = await asha.api.post('/chat/conversations/group', {
      name: 'Sales floor',
      memberIds: [String(ravi.user._id), String(meera.user._id)],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    group = res.body.data.conversation;
    assert.equal(group.members.length, 3);
    assert.equal(group.members.find((m) => m.name === 'Asha Demo').role, 'admin');
    const history = await ravi.api.get(`/chat/conversations/${group.id}/messages`);
    assert.match(history.body.data.messages[0].text, /created the group/);
    assert.equal(history.body.data.messages[0].kind, 'system');
  });

  it('records the group creation in the audit log, without message text', async () => {
    const entry = await server.models.AuditLog.findOne({ action: 'chat.group_create' }).lean();
    assert.ok(entry);
    assert.equal(entry.changes.name, 'Sales floor');
  });

  it('lets only admins rename, add and remove', async () => {
    const denied = await ravi.api.patch(`/chat/conversations/${group.id}`, { name: 'Mine now' });
    assert.equal(denied.status, 403);
    const renamed = await asha.api.patch(`/chat/conversations/${group.id}`, { name: 'Sales team' });
    assert.equal(renamed.body.data.conversation.name, 'Sales team');

    const add = await ravi.api.post(`/chat/conversations/${group.id}/members`, {
      userIds: [String(outsider.user._id)],
    });
    assert.equal(add.status, 403);
    const added = await asha.api.post(`/chat/conversations/${group.id}/members`, {
      userIds: [String(outsider.user._id)],
    });
    assert.equal(added.body.data.conversation.members.length, 4);
    const seen = await outsider.api.get(`/chat/conversations/${group.id}`);
    assert.equal(seen.status, 200);

    const removed = await asha.api.delete(`/chat/conversations/${group.id}/members/${outsider.user._id}`);
    assert.equal(removed.status, 200);
    const gone = await outsider.api.get(`/chat/conversations/${group.id}/messages`);
    assert.equal(gone.status, 404, 'a removed member loses access');
  });

  it('lets an admin delete someone else’s message, and audits it', async () => {
    const message = await send(ravi, group.id, { text: 'Spam spam' });
    const denied = await meera.api.delete(`/chat/messages/${message.id}`);
    assert.equal(denied.status, 403);
    const ok = await asha.api.delete(`/chat/messages/${message.id}`);
    assert.equal(ok.status, 200);
    const entry = await server.models.AuditLog.findOne({ action: 'chat.message_removed' }).lean();
    assert.ok(entry);
    assert.equal(JSON.stringify(entry).includes('Spam spam'), false);
  });

  it('hands the group to someone else when the last admin leaves', async () => {
    const left = await asha.api.delete(`/chat/conversations/${group.id}/members/${asha.user._id}`);
    assert.equal(left.body.data.left, true);
    const view = await ravi.api.get(`/chat/conversations/${group.id}`);
    assert.ok(view.body.data.conversation.members.some((m) => m.role === 'admin'));
    assert.ok(!view.body.data.conversation.members.some((m) => m.name === 'Asha Demo'));
  });

  it('keeps pin and mute private, and muted chats out of the unread badge', async () => {
    await send(ravi, group.id, { text: 'Anyone there?' });
    const before = (await meera.api.get('/chat/unread')).body.data.messages;
    const muted = await meera.api.patch(`/chat/conversations/${group.id}/me`, { muted: true, pinned: true });
    assert.equal(muted.body.data.conversation.muted, true);
    assert.equal(muted.body.data.conversation.pinned, true);
    const after = (await meera.api.get('/chat/unread')).body.data.messages;
    assert.ok(after < before);
    const other = await ravi.api.get(`/chat/conversations/${group.id}`);
    assert.equal(other.body.data.conversation.muted, false);
    assert.equal(other.body.data.conversation.pinned, false);
  });
});

describe('files', () => {
  it('sends a photo that only chat members can open', async () => {
    const chat = await direct(asha, ravi);
    const up = await request(server.app)
      .post(`${API}/chat/conversations/${chat.id}/files?name=site.jpg`)
      .set('Authorization', `Bearer ${asha.accessToken}`)
      .set('Content-Type', 'image/jpeg')
      .send(jpeg());
    assert.equal(up.status, 201, JSON.stringify(up.body));
    const file = up.body.data.file;

    // Before it is sent, only the uploader can open it.
    assert.equal((await ravi.api.get(`/chat/files/${file.id}`)).status, 404);
    assert.equal((await asha.api.get(`/chat/files/${file.id}`)).status, 200);

    const message = await send(asha, chat.id, { text: '', fileIds: [file.id] });
    assert.equal(message.attachments[0].mime, 'image/jpeg');
    const list = await ravi.api.get('/chat/conversations');
    assert.equal(list.body.data.conversations.find((c) => c.id === chat.id).lastMessage.preview, '📷 Photo');

    assert.equal((await ravi.api.get(`/chat/files/${file.id}`)).status, 200);
    assert.equal((await outsider.api.get(`/chat/files/${file.id}`)).status, 404);

    // A file can't be sent twice, or by someone else.
    const again = await asha.api.post(`/chat/conversations/${chat.id}/messages`, { fileIds: [file.id] });
    assert.equal(again.status, 400);

    // Deleting the message hides the file.
    await asha.api.delete(`/chat/messages/${message.id}`);
    assert.equal((await ravi.api.get(`/chat/files/${file.id}`)).status, 404);
  });

  it('refuses non-members, wrong types and oversized files', async () => {
    const chat = await direct(asha, ravi);
    const post = (who, body, type = 'image/jpeg') =>
      request(server.app)
        .post(`${API}/chat/conversations/${chat.id}/files`)
        .set('Authorization', `Bearer ${who.accessToken}`)
        .set('Content-Type', type)
        .send(body);
    assert.equal((await post(outsider, jpeg())).status, 404);
    assert.equal((await post(asha, Buffer.alloc(300, 7))).status, 400, 'bytes are not a real image');
    assert.equal((await post(asha, Buffer.alloc(300, 7), 'text/html')).status, 400);
    const big = Buffer.concat([jpeg(), Buffer.alloc(4 * 1024 * 1024)]);
    assert.ok([400, 413].includes((await post(asha, big)).status));
  });
});

describe('✨ writing help without an AI key', () => {
  it('reports itself unavailable and refuses politely', async () => {
    const status = await asha.api.get('/chat/ai/status');
    assert.equal(status.body.data.available, false);
    const res = await asha.api.post('/chat/ai/rewrite', { text: 'hello there' });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'AI_NOT_SET_UP');
  });
});

describe('live delivery', () => {
  it('pushes a chat.message to the other member on the notification stream, and not to outsiders', async () => {
    const http = server.app.listen(0);
    const base = `http://127.0.0.1:${http.address().port}${API}`;
    const aborters = [];

    async function listen(who) {
      const controller = new AbortController();
      aborters.push(controller);
      const res = await fetch(`${base}/notifications/stream`, {
        headers: { Authorization: `Bearer ${who.accessToken}` },
        signal: controller.signal,
      });
      const events = [];
      (async () => {
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          for await (const chunk of res.body) {
            buffer += decoder.decode(chunk, { stream: true });
            let at;
            while ((at = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, at);
              buffer = buffer.slice(at + 2);
              if (block.startsWith('data: ')) events.push(JSON.parse(block.slice(6)));
            }
          }
        } catch {
          // aborted at the end of the test
        }
      })();
      return events;
    }

    try {
      const raviEvents = await listen(ravi);
      const outsiderEvents = await listen(outsider);
      const ashaEvents = await listen(asha);
      const chat = await direct(asha, ravi);
      await send(asha, chat.id, { text: 'Live!' });
      await send(ravi, chat.id, { text: 'typing test' });
      await ravi.api.post(`/chat/conversations/${chat.id}/typing`);

      const deadline = Date.now() + 3000;
      while (
        Date.now() < deadline &&
        !(
          raviEvents.some((e) => e.type === 'chat.typing') && ashaEvents.some((e) => e.type === 'chat.typing')
        )
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const got = raviEvents.find((e) => e.type === 'chat.message' && e.message.text === 'Live!');
      assert.ok(got, 'the other member receives the message');
      assert.equal(got.conversationId, chat.id);
      assert.ok(
        ashaEvents.some((e) => e.type === 'chat.message' && e.message.text === 'Live!'),
        'sender’s other tabs too',
      );
      assert.ok(
        ashaEvents.some((e) => e.type === 'chat.typing'),
        'typing reaches the other person',
      );
      assert.ok(!raviEvents.some((e) => e.type === 'chat.typing'), 'not back to the one typing');
      assert.equal(
        outsiderEvents.filter((e) => e.type?.startsWith('chat.')).length,
        0,
        'outsiders get nothing',
      );
    } finally {
      for (const controller of aborters) controller.abort();
      await new Promise((resolve) => http.close(resolve));
    }
  });
});
