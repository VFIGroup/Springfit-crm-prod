import express, { Router } from 'express';
import { MAX_CHAT_FILE_BYTES } from '#constants/chat.js';
import { authenticate } from '#middlewares/authenticate.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo as requestInfo } from '#utils/request.js';
import * as ai from './chat-ai.service.js';
import * as files from './chat-file.service.js';
import * as links from './chat-link.service.js';
import * as chat from './chat.service.js';
import * as v from './chat.validation.js';

const router = Router();

// Everyone signed in can message colleagues; what they can read is decided by chat membership.
router.use(authenticate);
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const reply = (res, data, statusCode = 200) => sendSuccess(res, { statusCode, data });

router.get('/people', validate(v.peopleSchema), async (req, res) => {
  reply(res, { people: await chat.listPeople(req.user, req.query) });
});
// ✨ Writing help: whether it works here, and rewriting a draft (nothing is stored).
router.get('/ai/status', (_req, res) => reply(res, ai.rewriteStatus()));
router.post('/ai/rewrite', validate(v.rewriteSchema), async (req, res) => {
  reply(res, await ai.rewriteMessage(req.user, req.body));
});
// A small card for a ticket or customer link pasted in a chat (checked for this viewer).
router.get('/link-preview', validate(v.linkPreviewSchema), async (req, res) => {
  reply(res, { preview: await links.linkPreview(req.user, req.query) });
});
router.get('/unread', async (req, res) => reply(res, await chat.unreadSummary(req.user)));

router.get('/conversations', async (req, res) => {
  reply(res, { conversations: await chat.listConversations(req.user) });
});
router.post('/conversations/direct', validate(v.openDirectSchema), async (req, res) => {
  reply(res, { conversation: await chat.openDirect(req.user, req.body.userId) });
});
router.post('/conversations/group', validate(v.createGroupSchema), async (req, res) => {
  reply(res, { conversation: await chat.createGroup(req.user, req.body, requestInfo(req)) }, 201);
});
router.get('/conversations/:id', validate(v.conversationIdSchema), async (req, res) => {
  reply(res, { conversation: await chat.getConversation(req.user, req.params.id) });
});
router.patch('/conversations/:id', validate(v.renameGroupSchema), async (req, res) => {
  reply(res, { conversation: await chat.renameGroup(req.user, req.params.id, req.body.name) });
});
router.patch('/conversations/:id/me', validate(v.preferencesSchema), async (req, res) => {
  reply(res, { conversation: await chat.setPreferences(req.user, req.params.id, req.body) });
});
router.post('/conversations/:id/members', validate(v.addMembersSchema), async (req, res) => {
  reply(res, { conversation: await chat.addMembers(req.user, req.params.id, req.body.userIds) });
});
router.delete('/conversations/:id/members/:userId', validate(v.removeMemberSchema), async (req, res) => {
  reply(res, await chat.removeMember(req.user, req.params.id, req.params.userId));
});
router.patch('/conversations/:id/members/:userId', validate(v.memberAdminSchema), async (req, res) => {
  reply(res, {
    conversation: await chat.setMemberAdmin(req.user, req.params.id, req.params.userId, req.body.admin),
  });
});

router.get('/conversations/:id/messages', validate(v.listMessagesSchema), async (req, res) => {
  reply(res, await chat.listMessages(req.user, req.params.id, req.query));
});
router.post('/conversations/:id/messages', validate(v.sendMessageSchema), async (req, res) => {
  reply(res, { message: await chat.sendMessage(req.user, req.params.id, req.body) }, 201);
});
router.get('/conversations/:id/search', validate(v.searchSchema), async (req, res) => {
  reply(res, { messages: await chat.searchMessages(req.user, req.params.id, req.query) });
});
router.get('/conversations/:id/pinned', validate(v.conversationIdSchema), async (req, res) => {
  reply(res, { messages: await chat.listPinned(req.user, req.params.id) });
});
router.post('/conversations/:id/read', validate(v.conversationIdSchema), async (req, res) => {
  reply(res, await chat.markRead(req.user, req.params.id));
});
router.post('/conversations/:id/typing', validate(v.conversationIdSchema), async (req, res) => {
  reply(res, await chat.typing(req.user, req.params.id));
});

// Photos and PDFs: uploaded first (raw bytes), then sent with the message.
router.post(
  '/conversations/:id/files',
  express.raw({ type: files.CHAT_FILE_TYPES, limit: MAX_CHAT_FILE_BYTES }),
  validate(v.uploadFileSchema),
  async (req, res) => {
    reply(res, { file: await files.saveChatFile(req.user, req.params.id, req.body, req.query) }, 201);
  },
);
router.get('/files/:id', validate(v.fileIdSchema), async (req, res) => {
  reply(res, { file: await files.chatFileLink(req.user, req.params.id) });
});

router.patch('/messages/:id', validate(v.editMessageSchema), async (req, res) => {
  reply(res, { message: await chat.editMessage(req.user, req.params.id, req.body.text) });
});
router.delete('/messages/:id', validate(v.messageIdSchema), async (req, res) => {
  reply(res, { message: await chat.deleteMessage(req.user, req.params.id, requestInfo(req)) });
});
router.patch('/messages/:id/pin', validate(v.pinSchema), async (req, res) => {
  reply(res, { message: await chat.setPinned(req.user, req.params.id, req.body.pinned) });
});
router.post('/messages/:id/forward', validate(v.forwardSchema), async (req, res) => {
  reply(res, { messages: await chat.forwardMessage(req.user, req.params.id, req.body.conversationIds) }, 201);
});
router.get('/messages/:id/info', validate(v.messageIdSchema), async (req, res) => {
  reply(res, await chat.messageInfo(req.user, req.params.id));
});
router.post('/messages/:id/reactions', validate(v.reactionSchema), async (req, res) => {
  reply(res, { message: await chat.toggleReaction(req.user, req.params.id, req.body.emoji) });
});

export default router;
