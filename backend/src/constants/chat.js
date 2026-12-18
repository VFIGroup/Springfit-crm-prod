/** Staff messages (Messages tab): limits and vocabulary shared by the API and its tests. */

export const CONVERSATION_TYPES = Object.freeze({ DIRECT: 'direct', GROUP: 'group' });
export const MEMBER_ROLES = Object.freeze({ MEMBER: 'member', ADMIN: 'admin' });
export const MESSAGE_KINDS = Object.freeze({ TEXT: 'text', SYSTEM: 'system' });

/** Characters in one message. (A byte budget for the JSON body is set in app.js.) */
export const MAX_MESSAGE_CHARS = 3000;
export const MAX_GROUP_NAME_CHARS = 60;
export const MAX_GROUP_MEMBERS = 100;
export const MIN_GROUP_OTHERS = 2;
/** Files on one message. */
export const MAX_FILES_PER_MESSAGE = 5;
/** A person can edit their own message for this long. */
export const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Different emoji on one message. */
export const MAX_REACTION_KINDS = 20;
/** Photos and PDFs sent in chat (the browser shrinks photos first). */
export const MAX_CHAT_FILE_BYTES = 4 * 1024 * 1024;
/** Longest text the writing helper takes. */
export const MAX_REWRITE_CHARS = 2000;
export const PAGE_SIZE = 30;
/** Pinned messages in one chat. */
export const MAX_PINNED = 10;
/** Chats one message can be forwarded to at once. */
export const MAX_FORWARD_TARGETS = 5;
/** People tagged in one message. */
export const MAX_MENTIONS = 20;
/** Shortest and longest search text, and results per search. */
export const MIN_SEARCH_CHARS = 2;
export const MAX_SEARCH_CHARS = 80;
export const SEARCH_LIMIT = 30;

/**
 * What the ✨ writing helper can do with a message. `instruction` is what the AI is told;
 * `label` is what people see. The first one is the default when ✨ is pressed.
 */
export const REWRITE_MODES = Object.freeze([
  {
    key: 'improve',
    label: 'Improve',
    instruction:
      'Fix spelling, grammar and punctuation, and make it clearer and better worded. Keep the meaning, tone and length close to the original.',
  },
  {
    key: 'fix',
    label: 'Fix spelling only',
    instruction:
      'Fix spelling, grammar and punctuation only. Keep the wording and tone exactly as close to the original as possible.',
  },
  {
    key: 'professional',
    label: 'More professional',
    instruction:
      'Rewrite it so it sounds clear, polite and professional, suited to a message to a colleague or a manager.',
  },
  {
    key: 'friendly',
    label: 'Friendlier',
    instruction: 'Rewrite it so it sounds warm, friendly and relaxed, but still clear.',
  },
  {
    key: 'shorter',
    label: 'Shorter',
    instruction: 'Make it shorter and more direct. Keep every important detail.',
  },
  {
    key: 'longer',
    label: 'Fuller',
    instruction: 'Expand it a little into clearer, fuller sentences. Do not add any new facts.',
  },
  {
    key: 'english',
    label: 'Translate to English',
    instruction: 'Translate it into clear, natural English.',
  },
]);
export const REWRITE_MODE_KEYS = Object.freeze(REWRITE_MODES.map((mode) => mode.key));
/** Uses of ✨ one person can make per minute (it costs money, and a runaway script should stop). */
export const REWRITES_PER_MINUTE = 20;
