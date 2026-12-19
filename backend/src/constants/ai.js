/**
 * The AI models the WhatsApp assistant can use (WhatsApp → AI assistant). People with
 * whatsapp.manage pick one in the settings, or a different one per brand, to compare them.
 *
 * Prices are USD per 1M tokens from each provider's public price list (Anthropic, and OpenAI's
 * developers.openai.com pricing page, read 2026-12-17). Used only to estimate cost in the CRM;
 * the provider's own bill is the real number.
 */
export const AI_PROVIDERS = Object.freeze({ ANTHROPIC: 'anthropic', OPENAI: 'openai' });

export const AI_MODELS = Object.freeze([
  {
    key: 'claude-opus-5-5',
    provider: AI_PROVIDERS.ANTHROPIC,
    label: 'Claude Opus 5.5',
    level: 'Top',
    price: { input: 4, cachedInput: 0.2, cacheWrite: 5, output: 20 },
  },
  {
    key: 'claude-sonnet-5-5',
    provider: AI_PROVIDERS.ANTHROPIC,
    label: 'Claude Sonnet 5.5',
    level: 'Middle',
    price: { input: 2, cachedInput: 0.1, cacheWrite: 2.5, output: 10 },
  },
  {
    key: 'claude-haiku-5-5',
    provider: AI_PROVIDERS.ANTHROPIC,
    label: 'Claude Haiku 5.5',
    level: 'Cheapest',
    price: { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5 },
  },
  {
    key: 'gpt-6.3-astra',
    provider: AI_PROVIDERS.OPENAI,
    label: 'OpenAI GPT-6.3 Astra',
    level: 'Top',
    price: { input: 8, cachedInput: 0.4, cacheWrite: 8, output: 40 },
  },
  {
    key: 'gpt-6.1-terra',
    provider: AI_PROVIDERS.OPENAI,
    label: 'OpenAI GPT-6.1 Terra',
    level: 'Middle',
    price: { input: 1, cachedInput: 0.05, cacheWrite: 1, output: 5 },
  },
  {
    key: 'gpt-6-luna',
    provider: AI_PROVIDERS.OPENAI,
    label: 'OpenAI GPT-6 Luna',
    level: 'Cheapest',
    price: { input: 0.1, cachedInput: 0.01, cacheWrite: 0.1, output: 0.5 },
  },
]);

export const AI_MODEL_KEYS = Object.freeze(AI_MODELS.map((model) => model.key));
export const DEFAULT_AI_MODEL = 'claude-haiku-5-5';
export const aiModel = (key) => AI_MODELS.find((model) => model.key === key) ?? null;

/** What the assistant does on a brand's WhatsApp. */
export const AI_MODES = Object.freeze({
  // Nothing automatic (the "✨ Suggest" button still works for staff).
  OFF: 'off',
  // Writes a suggested reply for staff to check and send; never sends by itself.
  SUGGEST: 'suggest',
  // Replies to customers by itself until a person takes over.
  AUTO: 'auto',
});
export const AI_MODE_INFO = Object.freeze([
  { key: AI_MODES.OFF, label: 'Off', description: 'No automatic replies' },
  { key: AI_MODES.SUGGEST, label: 'Suggest', description: 'Writes a reply for staff to check and send' },
  { key: AI_MODES.AUTO, label: 'Auto-reply', description: 'Replies by itself until a person takes over' },
]);

/** Why the assistant alerts the team (its notify_team tool). */
export const AI_ALERT_REASONS = Object.freeze([
  { key: 'ready_to_buy', label: 'Ready to buy', handOver: false },
  { key: 'wants_call', label: 'Wants a call', handOver: false },
  { key: 'store_visit', label: 'Wants to visit a store', handOver: false },
  { key: 'complaint', label: 'Complaint / service', handOver: true },
  { key: 'needs_human', label: 'Asked for a person', handOver: true },
  { key: 'unsure', label: 'AI not sure', handOver: true },
]);

export const AI_LIMITS = Object.freeze({
  knowledge: 8000, // characters of brand knowledge (offers, FAQ, rules) per brand
  instructions: 4000,
  maxToolRounds: 4, // tool calls before the assistant must answer
  historyMessages: 30, // most recent chat messages the assistant reads
  defaultHumanWaitMinutes: 15,
  defaultMaxRepliesPerDay: 15, // per chat, a cost and loop guard
  defaultLowBalanceUsd: 3, // email Developers and Super Admins when estimated credit falls to this
  defaultOrbiDailyLimit: 200, // questions to Orbi per person per day (India time)
});

/** Orbi, the CRM helper: always the cheapest Claude model, kept short. */
export const ORBI = Object.freeze({
  model: 'claude-haiku-5-5',
  maxToolRounds: 4,
  maxOutputTokens: 1000,
  historyMessages: 6, // most recent messages of the conversation sent with a question
  messageChars: 2000, // longest question
  perMinute: 12, // questions per person per minute (a loop guard on top of the daily limit)
  listRows: 20, // most rows a list sends to the AI and shows
});

/** Rupees per US dollar, an estimate for showing costs in rupees (providers bill in dollars). */
export const USD_TO_INR = 85;

/** Providers that need credit (and so a balance to watch). */
export const CREDIT_PROVIDERS = Object.freeze([AI_PROVIDERS.ANTHROPIC, AI_PROVIDERS.OPENAI]);

export const CREDIT_PROVIDER_LABELS = Object.freeze({
  [AI_PROVIDERS.ANTHROPIC]: 'Anthropic (Claude)',
  [AI_PROVIDERS.OPENAI]: 'OpenAI',
});

/** Where credit is added, per provider (shown in the low-credit email and on the page). */
export const CREDIT_BILLING_LINKS = Object.freeze({
  [AI_PROVIDERS.ANTHROPIC]: 'https://platform.claude.com/settings/billing',
  [AI_PROVIDERS.OPENAI]: 'https://platform.openai.com/settings/organization/billing/overview',
});
