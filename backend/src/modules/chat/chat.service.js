/**
 * Staff messages: chats between people who work here. Everyone signed in can use them; what a
 * person can read is decided by membership, checked on every call (a chat id alone gives nothing).
 *
 * Live updates go out through the notification bus, so they reach the browser on the stream every
 * signed-in screen already keeps open. Sending, editing and so on are plain requests.
 */
import mongoose from 'mongoose';
import {
  CONVERSATION_TYPES as TYPES,
  EDIT_WINDOW_MS,
  MAX_GROUP_MEMBERS,
  MAX_MENTIONS,
  MAX_PINNED,
  MAX_REACTION_KINDS,
  MEMBER_ROLES,
  MESSAGE_KINDS,
  MIN_GROUP_OTHERS,
  PAGE_SIZE,
  SEARCH_LIMIT,
} from '#constants/chat.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { publish } from '#modules/notification/notification.bus.js';
import { isOnline } from '#modules/notification/presence.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { ChatConversation, ChatFile, ChatMessage } from './chat.model.js';

const idOf = (value) => (value ? String(value._id ?? value) : null);
const objectId = (value) => new mongoose.Types.ObjectId(String(value));
const MUTED_FOREVER = new Date('2099-01-01T00:00:00Z');
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- Small helpers --------------------------------------------------------------------------

/** People by id: { id, name, team, active }. Missing people (deleted accounts) get a stand-in. */
async function userCards(ids) {
  const unique = [...new Set(ids.filter(Boolean).map(idOf))];
  const users = unique.length
    ? await User.find({ _id: { $in: unique } })
        .select('name team isActive')
        .populate('team', 'name')
        .lean()
    : [];
  const cards = new Map(
    users.map((user) => [
      String(user._id),
      { id: String(user._id), name: user.name, team: user.team?.name ?? null, active: user.isActive },
    ]),
  );
  return (id) => cards.get(idOf(id)) ?? { id: idOf(id), name: 'Former colleague', team: null, active: false };
}

const clip = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

function previewOf(text, fileCount, mimes = []) {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean) return clip(clean, 120);
  if (fileCount > 0) return mimes.every((mime) => mime.startsWith('image/')) ? '📷 Photo' : '📎 File';
  return '';
}

/** Sends an event to everyone in the chat (optionally not to one person). */
function fanOut(conversation, event, { except } = {}) {
  for (const member of conversation.members) {
    if (except && idOf(member.user) === String(except)) continue;
    publish(idOf(member.user), event);
  }
}

/** The chat if this person is in it; otherwise "not found" (the same answer as for a made-up id). */
async function loadConversation(actor, id) {
  const conversation = await ChatConversation.findOne({ _id: id, 'members.user': actor.id });
  if (!conversation) throw ApiError.notFound('Chat not found', { code: 'CHAT_NOT_FOUND' });
  return conversation;
}

const memberOf = (conversation, userId) =>
  conversation.members.find((member) => idOf(member.user) === String(userId));
const isAdmin = (conversation, userId) => memberOf(conversation, userId)?.role === MEMBER_ROLES.ADMIN;

// ---- Shaping ----------------------------------------------------------------------------------

async function unreadCounts(conversations, me) {
  const result = new Map();
  await Promise.all(
    conversations.map(async (conversation) => {
      const mine = memberOf(conversation, me);
      // Cheap check first: nothing newer than what they have read, or the last message is theirs.
      if (
        !mine ||
        conversation.lastMessageAt <= mine.lastReadAt ||
        idOf(conversation.lastMessage?.sender) === me
      ) {
        result.set(idOf(conversation), { count: 0, mentions: 0 });
        return;
      }
      const unread = {
        conversation: conversation._id,
        createdAt: { $gt: mine.lastReadAt },
        sender: { $ne: me },
        kind: MESSAGE_KINDS.TEXT,
        deletedAt: null,
      };
      const count = await ChatMessage.countDocuments(unread);
      // Tags are looked for only when something is unread.
      const mentions = count > 0 ? await ChatMessage.countDocuments({ ...unread, mentions: me }) : 0;
      result.set(idOf(conversation), { count, mentions });
    }),
  );
  return result;
}

function toConversationDTO(conversation, me, card, unread = { count: 0, mentions: 0 }) {
  const mine = memberOf(conversation, me);
  const members = conversation.members.map((member) => ({
    ...card(member.user),
    role: member.role,
    lastReadAt: member.lastReadAt,
    online: isOnline(member.user),
  }));
  const last = conversation.lastMessage ?? {};
  return {
    id: idOf(conversation),
    type: conversation.type,
    name: conversation.name,
    createdBy: idOf(conversation.createdBy),
    members,
    other: conversation.type === TYPES.DIRECT ? (members.find((member) => member.id !== me) ?? null) : null,
    lastMessage: last.message
      ? {
          id: idOf(last.message),
          sender: last.sender ? card(last.sender) : null,
          preview: last.preview ?? '',
          at: conversation.lastMessageAt,
        }
      : null,
    lastMessageAt: conversation.lastMessageAt,
    unread: unread.count,
    mentions: unread.mentions,
    pinned: Boolean(mine?.pinned),
    muted: Boolean(mine?.mutedUntil && mine.mutedUntil > new Date()),
    createdAt: conversation.createdAt,
  };
}

const plain = (doc) => (typeof doc.toObject === 'function' ? doc.toObject() : doc);

/** Messages as the API sends them: sender names, the message replied to, and files filled in. */
async function hydrateMessages(docs) {
  const messages = docs.map(plain);
  const replyIds = messages.map((message) => message.replyTo).filter(Boolean);
  const replies = replyIds.length
    ? await ChatMessage.find({ _id: { $in: replyIds } })
        .select('sender text attachments deletedAt kind')
        .lean()
    : [];
  const fileIds = messages.flatMap((message) => message.attachments.map((item) => item.file));
  const files = fileIds.length
    ? await ChatFile.find({ _id: { $in: fileIds } })
        .select('name mime bytes')
        .lean()
    : [];
  const fileById = new Map(files.map((file) => [String(file._id), file]));
  const replyById = new Map(replies.map((reply) => [String(reply._id), reply]));
  const card = await userCards([
    ...messages.map((message) => message.sender),
    ...replies.map((reply) => reply.sender),
    ...messages.flatMap((message) => message.mentions ?? []),
    ...messages.map((message) => message.deletedBy),
  ]);

  const fileDTOs = (message) =>
    message.attachments
      .map((item) => fileById.get(String(item.file)))
      .filter(Boolean)
      .map((file) => ({ id: idOf(file), name: file.name, mime: file.mime, bytes: file.bytes }));

  return messages.map((message) => {
    const deleted = Boolean(message.deletedAt);
    const reply = message.replyTo ? replyById.get(String(message.replyTo)) : null;
    return {
      id: idOf(message),
      conversationId: idOf(message.conversation),
      kind: message.kind,
      sender: message.sender ? card(message.sender) : null,
      text: deleted ? '' : message.text,
      attachments: deleted ? [] : fileDTOs(message),
      mentions: deleted
        ? []
        : (message.mentions ?? []).map((userId) => card(userId)).map(({ id, name }) => ({ id, name })),
      forwarded: Boolean(message.forwarded) && !deleted,
      pinned: Boolean(message.pinnedAt) && !deleted,
      replyTo: message.replyTo
        ? {
            id: idOf(message.replyTo),
            sender: reply?.sender ? card(reply.sender) : null,
            deleted: !reply || Boolean(reply.deletedAt),
            preview:
              !reply || reply.deletedAt
                ? ''
                : previewOf(
                    reply.text,
                    reply.attachments.length,
                    fileDTOs(reply).map((file) => file.mime),
                  ),
          }
        : null,
      reactions: deleted
        ? []
        : message.reactions
            .filter((reaction) => reaction.users.length > 0)
            .map((reaction) => ({
              emoji: reaction.emoji,
              users: reaction.users.map(idOf),
            })),
      editedAt: message.editedAt,
      deleted,
      // Who removed it, so the chat can say "You deleted…" or "Asha deleted…" instead of a blank gap.
      deletedBy: deleted && message.deletedBy ? card(message.deletedBy) : null,
      clientId: message.clientId ?? null,
      createdAt: message.createdAt,
    };
  });
}

// ---- People -----------------------------------------------------------------------------------

/** Colleagues to start a chat with (name and team only). */
export async function listPeople(actor, { q = '', limit = 50 } = {}) {
  const filter = { isActive: true, _id: { $ne: actor.id } };
  if (q.trim()) filter.name = { $regex: escapeRegex(q.trim()), $options: 'i' };
  const users = await User.find(filter)
    .select('name team')
    .populate('team', 'name')
    .sort({ name: 1 })
    .limit(limit)
    .lean();
  return users.map((user) => ({
    id: String(user._id),
    name: user.name,
    team: user.team?.name ?? null,
    online: isOnline(user._id),
  }));
}

// ---- Chats ------------------------------------------------------------------------------------

export async function listConversations(actor) {
  const conversations = await ChatConversation.find({ 'members.user': actor.id })
    .sort({ lastMessageAt: -1 })
    .limit(300);
  const unread = await unreadCounts(conversations, actor.id);
  const card = await userCards(
    conversations.flatMap((conversation) => [
      ...conversation.members.map((member) => member.user),
      conversation.lastMessage?.sender,
    ]),
  );
  return conversations.map((conversation) =>
    toConversationDTO(conversation, actor.id, card, unread.get(idOf(conversation))),
  );
}

async function conversationDTOFor(conversation, actor) {
  const [unread, card] = await Promise.all([
    unreadCounts([conversation], actor.id),
    userCards([...conversation.members.map((member) => member.user), conversation.lastMessage?.sender]),
  ]);
  return toConversationDTO(conversation, actor.id, card, unread.get(idOf(conversation)));
}

export async function getConversation(actor, id) {
  return conversationDTOFor(await loadConversation(actor, id), actor);
}

/** Unread totals for the menu badge: muted chats don't count. */
export async function unreadSummary(actor) {
  const conversations = await ChatConversation.find({ 'members.user': actor.id }).select(
    'members lastMessage lastMessageAt',
  );
  const counts = await unreadCounts(conversations, actor.id);
  const now = new Date();
  let messages = 0;
  let chats = 0;
  for (const conversation of conversations) {
    const mine = memberOf(conversation, actor.id);
    const { count, mentions } = counts.get(idOf(conversation)) ?? { count: 0, mentions: 0 };
    if (count === 0) continue;
    // A muted chat stays quiet, except for messages that tag you.
    const muted = mine.mutedUntil && mine.mutedUntil > now;
    if (muted && mentions === 0) continue;
    messages += muted ? mentions : count;
    chats += 1;
  }
  return { messages, chats };
}

/** The one direct chat between two people, created the first time. */
export async function openDirect(actor, userId) {
  if (String(userId) === String(actor.id)) {
    throw ApiError.badRequest('You cannot message yourself', { code: 'CHAT_SELF' });
  }
  const other = await User.findOne({ _id: userId, isActive: true }).select('_id').lean();
  if (!other) throw ApiError.notFound('That person is not available');
  const directKey = [String(actor.id), String(userId)].sort().join(':');
  let conversation = await ChatConversation.findOne({ directKey });
  if (!conversation) {
    try {
      conversation = await ChatConversation.create({
        type: TYPES.DIRECT,
        createdBy: actor.id,
        directKey,
        members: [{ user: actor.id }, { user: userId }],
        lastMessageAt: new Date(0),
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      conversation = await ChatConversation.findOne({ directKey }); // the other person did it first
    }
  }
  return conversationDTOFor(conversation, actor);
}

async function activeUserIds(ids) {
  const users = await User.find({ _id: { $in: ids }, isActive: true })
    .select('_id')
    .lean();
  return users.map((user) => String(user._id));
}

async function systemMessage(conversation, text) {
  const message = await ChatMessage.create({
    conversation: conversation._id,
    kind: MESSAGE_KINDS.SYSTEM,
    text,
  });
  await ChatConversation.updateOne(
    { _id: conversation._id },
    {
      $set: {
        lastMessage: { message: message._id, sender: null, preview: text },
        lastMessageAt: message.createdAt,
      },
    },
  );
  const [dto] = await hydrateMessages([message]);
  fanOut(conversation, { type: 'chat.message', conversationId: idOf(conversation), message: dto });
}

export async function createGroup(actor, { name, memberIds }, requestInfo) {
  const others = [...new Set(memberIds.map(String))].filter((id) => id !== String(actor.id));
  if (others.length < MIN_GROUP_OTHERS) {
    throw ApiError.badRequest(`Add at least ${MIN_GROUP_OTHERS} people to a group`, {
      code: 'CHAT_GROUP_SIZE',
    });
  }
  if (others.length + 1 > MAX_GROUP_MEMBERS) {
    throw ApiError.badRequest(`A group can have ${MAX_GROUP_MEMBERS} people at most`, {
      code: 'CHAT_GROUP_SIZE',
    });
  }
  if ((await activeUserIds(others)).length !== others.length) {
    throw ApiError.badRequest('One of those people is not available', { code: 'CHAT_MEMBER_UNAVAILABLE' });
  }
  const conversation = await ChatConversation.create({
    type: TYPES.GROUP,
    name,
    createdBy: actor.id,
    members: [{ user: actor.id, role: MEMBER_ROLES.ADMIN }, ...others.map((user) => ({ user }))],
    lastMessageAt: new Date(),
  });
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.CHAT_GROUP_CREATE,
    target: { type: 'chat', id: conversation._id },
    changes: { name, members: others.length + 1 },
    requestInfo,
  });
  await systemMessage(conversation, `${actor.name} created the group “${name}”`);
  const fresh = await ChatConversation.findById(conversation._id);
  return conversationDTOFor(fresh, actor);
}

function requireGroupAdmin(conversation, actor) {
  if (conversation.type !== TYPES.GROUP) {
    throw ApiError.badRequest('This is not a group', { code: 'CHAT_NOT_GROUP' });
  }
  if (!isAdmin(conversation, actor.id)) {
    throw ApiError.forbidden('Only group admins can do that', { code: 'CHAT_ADMIN_ONLY' });
  }
}

async function announceChange(conversation, actor, text) {
  const fresh = await ChatConversation.findById(conversation._id);
  await systemMessage(fresh, text);
  fanOut(fresh, { type: 'chat.conversation', conversationId: idOf(fresh) });
  return conversationDTOFor(fresh, actor);
}

export async function renameGroup(actor, id, name) {
  const conversation = await loadConversation(actor, id);
  requireGroupAdmin(conversation, actor);
  conversation.name = name;
  await conversation.save();
  return announceChange(conversation, actor, `${actor.name} renamed the group to “${name}”`);
}

export async function addMembers(actor, id, userIds) {
  const conversation = await loadConversation(actor, id);
  requireGroupAdmin(conversation, actor);
  const fresh = [...new Set(userIds.map(String))].filter((userId) => !memberOf(conversation, userId));
  if (fresh.length === 0) return conversationDTOFor(conversation, actor);
  if (conversation.members.length + fresh.length > MAX_GROUP_MEMBERS) {
    throw ApiError.badRequest(`A group can have ${MAX_GROUP_MEMBERS} people at most`, {
      code: 'CHAT_GROUP_SIZE',
    });
  }
  if ((await activeUserIds(fresh)).length !== fresh.length) {
    throw ApiError.badRequest('One of those people is not available', { code: 'CHAT_MEMBER_UNAVAILABLE' });
  }
  conversation.members.push(...fresh.map((user) => ({ user })));
  await conversation.save();
  const card = await userCards(fresh);
  return announceChange(
    conversation,
    actor,
    `${actor.name} added ${fresh.map((userId) => card(userId).name).join(', ')}`,
  );
}

/** An admin removes someone, or a person leaves (their own id). */
export async function removeMember(actor, id, userId) {
  const conversation = await loadConversation(actor, id);
  if (conversation.type !== TYPES.GROUP) {
    throw ApiError.badRequest('You cannot leave a direct chat', { code: 'CHAT_NOT_GROUP' });
  }
  const leaving = String(userId) === String(actor.id);
  if (!leaving) requireGroupAdmin(conversation, actor);
  const target = memberOf(conversation, userId);
  if (!target) throw ApiError.notFound('That person is not in this group');

  conversation.members = conversation.members.filter((member) => idOf(member.user) !== String(userId));
  // Someone must stay in charge: hand over to whoever has been here longest.
  if (
    conversation.members.length > 0 &&
    !conversation.members.some((member) => member.role === MEMBER_ROLES.ADMIN)
  ) {
    conversation.members[0].role = MEMBER_ROLES.ADMIN;
  }
  await conversation.save();
  const card = await userCards([userId]);
  const text = leaving ? `${card(userId).name} left` : `${actor.name} removed ${card(userId).name}`;
  await systemMessage(conversation, text);
  // The person removed needs to know too, so their screen drops the chat.
  publish(String(userId), { type: 'chat.conversation', conversationId: idOf(conversation), removed: true });
  fanOut(conversation, { type: 'chat.conversation', conversationId: idOf(conversation) });
  return leaving ? { left: true } : conversationDTOFor(conversation, actor);
}

export async function setMemberAdmin(actor, id, userId, admin) {
  const conversation = await loadConversation(actor, id);
  requireGroupAdmin(conversation, actor);
  const target = memberOf(conversation, userId);
  if (!target) throw ApiError.notFound('That person is not in this group');
  const role = admin ? MEMBER_ROLES.ADMIN : MEMBER_ROLES.MEMBER;
  if (
    !admin &&
    !conversation.members.some(
      (member) => idOf(member.user) !== String(userId) && member.role === MEMBER_ROLES.ADMIN,
    )
  ) {
    throw ApiError.badRequest('A group needs at least one admin', { code: 'CHAT_LAST_ADMIN' });
  }
  target.role = role;
  await conversation.save();
  const card = await userCards([userId]);
  return announceChange(
    conversation,
    actor,
    admin ? `${card(userId).name} is now an admin` : `${card(userId).name} is no longer an admin`,
  );
}

/** Pin or mute for this person only. */
export async function setPreferences(actor, id, { pinned, muted }) {
  const conversation = await loadConversation(actor, id);
  const mine = memberOf(conversation, actor.id);
  if (pinned !== undefined) mine.pinned = pinned;
  if (muted !== undefined) mine.mutedUntil = muted ? MUTED_FOREVER : null;
  await conversation.save();
  return conversationDTOFor(conversation, actor);
}

// ---- Messages ---------------------------------------------------------------------------------

export async function listMessages(actor, id, { before, limit = PAGE_SIZE } = {}) {
  const conversation = await loadConversation(actor, id);
  const filter = { conversation: conversation._id };
  if (before) filter._id = { $lt: before };
  const found = await ChatMessage.find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = found.length > limit;
  const page = found.slice(0, limit).reverse();
  return { messages: await hydrateMessages(page), hasMore };
}

/** Files this person uploaded to this chat that no message uses yet. */
async function claimableFiles(actor, conversation, fileIds) {
  const unique = [...new Set(fileIds.map(String))];
  if (unique.length === 0) return [];
  const files = await ChatFile.find({
    _id: { $in: unique },
    conversation: conversation._id,
    uploadedBy: actor.id,
    message: null,
  })
    .select('mime')
    .lean();
  if (files.length !== unique.length) {
    throw ApiError.badRequest('One of the files could not be sent. Add it again.', {
      code: 'FILE_NOT_USABLE',
    });
  }
  return files;
}

async function assertCanSend(conversation, actor) {
  if (conversation.type !== TYPES.DIRECT) return;
  const otherId = conversation.members
    .map((member) => idOf(member.user))
    .find((userId) => userId !== String(actor.id));
  const stillHere = otherId && (await User.exists({ _id: otherId, isActive: true }));
  if (!stillHere) {
    throw ApiError.badRequest('This person is no longer active, so you cannot message them', {
      code: 'CHAT_RECIPIENT_INACTIVE',
    });
  }
}

/** Saves a message and its files, updates the chat's preview, and tells the members. */
async function persistMessage(actor, conversation, { body, replyTo, files, clientId, mentions, forwarded }) {
  const message = await ChatMessage.create({
    conversation: conversation._id,
    sender: actor.id,
    text: body,
    replyTo: replyTo || null,
    attachments: files.map((file) => ({ file: file._id })),
    mentions,
    forwarded,
    clientId,
  });
  if (files.length > 0) {
    await ChatFile.updateMany(
      { _id: { $in: files.map((file) => file._id) } },
      { $set: { message: message._id } },
    );
  }
  await ChatConversation.updateOne(
    { _id: conversation._id },
    {
      $set: {
        lastMessage: {
          message: message._id,
          sender: actor.id,
          preview: previewOf(
            body,
            files.length,
            files.map((file) => file.mime),
          ),
        },
        lastMessageAt: message.createdAt,
        // Sending counts as reading everything before it.
        'members.$[me].lastReadAt': message.createdAt,
      },
    },
    { arrayFilters: [{ 'me.user': objectId(actor.id) }] },
  );
  const [dto] = await hydrateMessages([message]);
  fanOut(conversation, { type: 'chat.message', conversationId: idOf(conversation), message: dto });
  return dto;
}

/** Tagged people: only others in this chat count, so a tag never tells a stranger anything. */
const validMentions = (conversation, actor, ids) =>
  [...new Set(ids.map(String))]
    .filter((userId) => userId !== String(actor.id) && memberOf(conversation, userId))
    .slice(0, MAX_MENTIONS);

export async function sendMessage(
  actor,
  id,
  { text = '', replyTo = null, fileIds = [], clientId, mentions = [] },
) {
  const conversation = await loadConversation(actor, id);
  await assertCanSend(conversation, actor);

  const sentAlready = async () => {
    if (!clientId) return null;
    const existing = await ChatMessage.findOne({
      conversation: conversation._id,
      sender: actor.id,
      clientId,
    });
    return existing ? (await hydrateMessages([existing]))[0] : null;
  };
  const duplicate = await sentAlready();
  if (duplicate) return duplicate;

  const body = text.trim();
  if (!body && fileIds.length === 0) {
    throw ApiError.badRequest('Write a message or add a file', { code: 'CHAT_EMPTY' });
  }
  if (replyTo && !(await ChatMessage.exists({ _id: replyTo, conversation: conversation._id }))) {
    throw ApiError.badRequest('The message you are replying to is gone', { code: 'CHAT_REPLY_GONE' });
  }
  const files = await claimableFiles(actor, conversation, fileIds);
  try {
    return await persistMessage(actor, conversation, {
      body,
      replyTo,
      files,
      clientId,
      mentions: validMentions(conversation, actor, mentions),
      forwarded: false,
    });
  } catch (error) {
    if (error.code === 11000) {
      const again = await sentAlready();
      if (again) return again;
    }
    throw error;
  }
}

/**
 * Sends a copy of a message to other chats this person is in. The text and files are copied (the
 * files are shared, not uploaded again); replies, tags and reactions are not.
 */
export async function forwardMessage(actor, messageId, conversationIds) {
  const { message } = await loadMessage(actor, messageId);
  if (message.kind !== MESSAGE_KINDS.TEXT || message.deletedAt) {
    throw ApiError.badRequest('That message cannot be forwarded', { code: 'CHAT_NO_FORWARD' });
  }
  const targets = [...new Set(conversationIds.map(String))];
  const sources = message.attachments.length
    ? await ChatFile.find({ _id: { $in: message.attachments.map((item) => item.file) } }).lean()
    : [];
  // Check every chat first so it is all or nothing.
  const chats = [];
  for (const targetId of targets) {
    const target = await loadConversation(actor, targetId);
    await assertCanSend(target, actor);
    chats.push(target);
  }
  const sent = [];
  for (const target of chats) {
    const copies = sources.length
      ? await ChatFile.insertMany(
          sources.map((file) => ({
            conversation: target._id,
            uploadedBy: actor.id,
            name: file.name,
            file: file.file,
            mime: file.mime,
            bytes: file.bytes,
          })),
        )
      : [];
    sent.push(
      await persistMessage(actor, target, {
        body: message.text,
        replyTo: null,
        files: copies,
        clientId: undefined,
        mentions: [],
        forwarded: true,
      }),
    );
  }
  return sent;
}

async function loadMessage(actor, messageId) {
  const message = await ChatMessage.findById(messageId);
  if (!message) throw ApiError.notFound('Message not found');
  const conversation = await loadConversation(actor, message.conversation);
  return { message, conversation };
}

async function refreshLastMessage(conversation, message, preview) {
  if (idOf(conversation.lastMessage?.message) !== idOf(message)) return;
  await ChatConversation.updateOne({ _id: conversation._id }, { $set: { 'lastMessage.preview': preview } });
}

async function publishUpdate(conversation, message) {
  const [dto] = await hydrateMessages([message]);
  fanOut(conversation, { type: 'chat.update', conversationId: idOf(conversation), message: dto });
  return dto;
}

export async function editMessage(actor, messageId, text) {
  const { message, conversation } = await loadMessage(actor, messageId);
  if (message.kind !== MESSAGE_KINDS.TEXT || idOf(message.sender) !== String(actor.id) || message.deletedAt) {
    throw ApiError.forbidden('You can only edit your own messages', { code: 'CHAT_NOT_YOURS' });
  }
  if (Date.now() - message.createdAt.getTime() > EDIT_WINDOW_MS) {
    throw ApiError.badRequest('Messages can be edited for 24 hours after sending', {
      code: 'CHAT_EDIT_WINDOW',
    });
  }
  const body = text.trim();
  if (!body && message.attachments.length === 0) {
    throw ApiError.badRequest('A message cannot be empty. Delete it instead.', { code: 'CHAT_EMPTY' });
  }
  if (body === message.text) return (await hydrateMessages([message]))[0];
  message.text = body;
  message.editedAt = new Date();
  await message.save();
  await refreshLastMessage(conversation, message, previewOf(body, message.attachments.length));
  return publishUpdate(conversation, message);
}

export async function deleteMessage(actor, messageId, requestInfo) {
  const { message, conversation } = await loadMessage(actor, messageId);
  const own = idOf(message.sender) === String(actor.id);
  const adminRemoval = !own && conversation.type === TYPES.GROUP && isAdmin(conversation, actor.id);
  if (message.kind !== MESSAGE_KINDS.TEXT || (!own && !adminRemoval)) {
    throw ApiError.forbidden('You can only delete your own messages', { code: 'CHAT_NOT_YOURS' });
  }
  if (message.deletedAt) return (await hydrateMessages([message]))[0];
  message.deletedAt = new Date();
  message.deletedBy = actor.id;
  message.reactions = [];
  await message.save();
  if (adminRemoval) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.CHAT_MESSAGE_REMOVED,
      target: { type: 'chat', id: conversation._id },
      changes: { author: idOf(message.sender) },
      requestInfo,
    });
  }
  await refreshLastMessage(conversation, message, 'Message deleted');
  return publishUpdate(conversation, message);
}

/** Adds the emoji from this person, or takes it away if they already used it (a toggle). */
export async function toggleReaction(actor, messageId, emoji) {
  const { message, conversation } = await loadMessage(actor, messageId);
  if (message.deletedAt || message.kind !== MESSAGE_KINDS.TEXT) {
    throw ApiError.badRequest('You cannot react to that message', { code: 'CHAT_NO_REACTION' });
  }
  const me = objectId(actor.id);
  const existing = message.reactions.find((reaction) => reaction.emoji === emoji);
  if (existing?.users.some((userId) => idOf(userId) === String(actor.id))) {
    await ChatMessage.updateOne(
      { _id: message._id, 'reactions.emoji': emoji },
      { $pull: { 'reactions.$.users': me } },
    );
    await ChatMessage.updateOne({ _id: message._id }, { $pull: { reactions: { users: { $size: 0 } } } });
  } else if (existing) {
    await ChatMessage.updateOne(
      { _id: message._id, 'reactions.emoji': emoji },
      { $addToSet: { 'reactions.$.users': me } },
    );
  } else {
    if (message.reactions.length >= MAX_REACTION_KINDS) {
      throw ApiError.badRequest('That message has too many different reactions', {
        code: 'CHAT_TOO_MANY_REACTIONS',
      });
    }
    const added = await ChatMessage.updateOne(
      { _id: message._id, 'reactions.emoji': { $ne: emoji } },
      { $push: { reactions: { emoji, users: [me] } } },
    );
    if (added.modifiedCount === 0) {
      // Someone added the same emoji a moment ago: join theirs.
      await ChatMessage.updateOne(
        { _id: message._id, 'reactions.emoji': emoji },
        { $addToSet: { 'reactions.$.users': me } },
      );
    }
  }
  return publishUpdate(conversation, await ChatMessage.findById(message._id));
}

/** Marks the chat read (for this person) and lets the others see the "seen" ticks. */
export async function markRead(actor, id) {
  const conversation = await loadConversation(actor, id);
  const now = new Date();
  await ChatConversation.updateOne(
    { _id: conversation._id },
    { $set: { 'members.$[me].lastReadAt': now } },
    { arrayFilters: [{ 'me.user': objectId(actor.id) }] },
  );
  fanOut(conversation, {
    type: 'chat.read',
    conversationId: idOf(conversation),
    userId: String(actor.id),
    at: now,
  });
  return unreadSummary(actor);
}

const lastTyping = new Map(); // "chat:user" -> ms
const TYPING_GAP_MS = 1500;

/** "Someone is typing…" for the others. Nothing is stored. */
export async function typing(actor, id) {
  const key = `${id}:${actor.id}`;
  const now = Date.now();
  if (now - (lastTyping.get(key) ?? 0) < TYPING_GAP_MS) return { sent: false };
  lastTyping.set(key, now);
  if (lastTyping.size > 5000) {
    for (const [oldKey, at] of lastTyping) if (now - at > 60_000) lastTyping.delete(oldKey);
  }
  const conversation = await loadConversation(actor, id);
  fanOut(
    conversation,
    {
      type: 'chat.typing',
      conversationId: idOf(conversation),
      user: { id: String(actor.id), name: actor.name },
    },
    { except: actor.id },
  );
  return { sent: true };
}

// ---- Search, pins and message info -----------------------------------------------------------

/** Messages in this chat containing the text, newest first (deleted and system messages left out). */
export async function searchMessages(actor, id, { q, limit = SEARCH_LIMIT }) {
  const conversation = await loadConversation(actor, id);
  const found = await ChatMessage.find({
    conversation: conversation._id,
    kind: MESSAGE_KINDS.TEXT,
    deletedAt: null,
    text: { $regex: escapeRegex(q.trim()), $options: 'i' },
  })
    .sort({ _id: -1 })
    .limit(limit)
    .lean();
  return hydrateMessages(found);
}

/** The chat's pinned messages, most recently pinned first. */
export async function listPinned(actor, id) {
  const conversation = await loadConversation(actor, id);
  const found = await ChatMessage.find({
    conversation: conversation._id,
    pinnedAt: { $ne: null },
    deletedAt: null,
  })
    .sort({ pinnedAt: -1 })
    .limit(MAX_PINNED)
    .lean();
  return hydrateMessages(found);
}

/** Anyone in the chat can pin or unpin; everyone sees it, and the chat says who did it. */
export async function setPinned(actor, messageId, pinned) {
  const { message, conversation } = await loadMessage(actor, messageId);
  if (message.kind !== MESSAGE_KINDS.TEXT || message.deletedAt) {
    throw ApiError.badRequest('You cannot pin that message', { code: 'CHAT_NO_PIN' });
  }
  if (Boolean(message.pinnedAt) === pinned) return (await hydrateMessages([message]))[0];
  if (pinned) {
    const count = await ChatMessage.countDocuments({
      conversation: conversation._id,
      pinnedAt: { $ne: null },
      deletedAt: null,
    });
    if (count >= MAX_PINNED) {
      throw ApiError.badRequest(`A chat can have ${MAX_PINNED} pinned messages. Unpin one first.`, {
        code: 'CHAT_TOO_MANY_PINS',
      });
    }
  }
  message.pinnedAt = pinned ? new Date() : null;
  message.pinnedBy = pinned ? actor.id : null;
  await message.save();
  const dto = await publishUpdate(conversation, message);
  if (pinned) await systemMessage(conversation, `${actor.name} pinned a message`);
  return dto;
}

/** Who has seen one of my messages (read receipts). Only for your own messages. */
export async function messageInfo(actor, messageId) {
  const { message, conversation } = await loadMessage(actor, messageId);
  if (message.kind !== MESSAGE_KINDS.TEXT || idOf(message.sender) !== String(actor.id)) {
    throw ApiError.forbidden('You can only see details of your own messages', { code: 'CHAT_NOT_YOURS' });
  }
  const others = conversation.members.filter((member) => idOf(member.user) !== String(actor.id));
  const card = await userCards(others.map((member) => member.user));
  const seen = [];
  const notYet = [];
  for (const member of others) {
    const person = card(member.user);
    if (member.lastReadAt >= message.createdAt) seen.push({ ...person, at: member.lastReadAt });
    else notYet.push(person);
  }
  seen.sort((a, b) => b.at - a.at);
  return { sentAt: message.createdAt, seen, notYet };
}
