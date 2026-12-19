/**
 * The AI providers behind the WhatsApp assistant, behind one interface so the model is a setting:
 *
 *   aiProviders.run({ model, system, history, tools, executeTool, maxRounds, maxTokens?, effort? })
 *     -> { text, refused, usage: { input, cachedInput, cacheWrite, output, calls } }
 *
 * `history` is [{ role: 'user' | 'assistant' | 'system', text }] (a trailing 'system' entry is
 * the CRM's note for this turn). Each provider runs its own tool loop: the model may call tools
 * (`executeTool(name, input)` returns a string), then answers in plain text.
 *
 * Anthropic (Claude) uses the official SDK; OpenAI uses its Chat Completions REST API.
 */
import Anthropic from '@anthropic-ai/sdk';
import { config } from '#config/env.js';
import { AI_PROVIDERS, aiModel } from '#constants/ai.js';

const TIMEOUT_MS = 60_000;
// A WhatsApp reply is short; this leaves room for the model's thinking as well.
const MAX_OUTPUT_TOKENS = 4000;
// Claude models that take Anthropic's server-side refusal fallback (another model answers a
// request the first one declines). Haiku has none.
const SERVER_FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

/** A provider problem worth showing to the admin (bad key, model not available, rate limit…). */
export class AiProviderError extends Error {
  constructor(message, { code = 'AI_PROVIDER_ERROR', status = null, cause } = {}) {
    super(message, { cause });
    this.name = 'AiProviderError';
    this.code = code;
    this.status = status;
  }
}

/** Which providers have an API key on this server. */
export function providerStatus() {
  return {
    [AI_PROVIDERS.ANTHROPIC]: Boolean(config.ai.anthropicKey),
    [AI_PROVIDERS.OPENAI]: Boolean(config.ai.openaiKey),
  };
}

const emptyUsage = () => ({ input: 0, cachedInput: 0, cacheWrite: 0, output: 0, calls: 0 });

// ---- Anthropic (Claude) ----

let anthropicClient = null;
function anthropic() {
  anthropicClient ??= new Anthropic({ apiKey: config.ai.anthropicKey, timeout: TIMEOUT_MS, maxRetries: 2 });
  return anthropicClient;
}

/** For tests: forget the client (so a test's fetch stub is picked up). */
export function resetAiClients() {
  anthropicClient = null;
}

const NO_CREDIT_MESSAGE = 'The AI provider says its credit has run out. Developers have been emailed.';

function anthropicError(error) {
  // Anthropic answers an empty prepaid balance with a 400: "Your credit balance is too low…".
  if (error instanceof Anthropic.APIError && /credit balance is too low/i.test(error.message ?? '')) {
    return new AiProviderError(NO_CREDIT_MESSAGE, {
      code: 'AI_NO_CREDIT',
      status: error.status ?? 400,
      cause: error,
    });
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return new AiProviderError('Anthropic refused the API key (check ANTHROPIC_API_KEY).', {
      code: 'AI_AUTH',
      status: 401,
      cause: error,
    });
  }
  if (error instanceof Anthropic.NotFoundError) {
    return new AiProviderError('This Claude model is not available on your Anthropic account.', {
      code: 'AI_MODEL_UNAVAILABLE',
      status: 404,
      cause: error,
    });
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new AiProviderError('Anthropic is rate limiting us; try again in a minute.', {
      code: 'AI_RATE_LIMIT',
      status: 429,
      cause: error,
    });
  }
  if (error instanceof Anthropic.APIError) {
    return new AiProviderError(`Anthropic error: ${error.message}`, {
      status: error.status ?? null,
      cause: error,
    });
  }
  return error;
}

async function runAnthropic({
  model,
  system,
  history,
  tools,
  executeTool,
  maxRounds,
  maxTokens = MAX_OUTPUT_TOKENS,
  effort = 'low',
}) {
  const client = anthropic();
  const usage = emptyUsage();
  const messages = history.map((entry) => ({ role: entry.role, content: entry.text }));
  const toolDefs = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.schema,
  }));

  for (let round = 0; round <= maxRounds; round += 1) {
    const params = {
      model,
      max_tokens: maxTokens,
      // Caches the stable start (tools, instructions, brand info) and the chat so far.
      cache_control: { type: 'ephemeral' },
      system,
      // (No tools at all, e.g. rewriting a message: leave both out.)
      ...(toolDefs.length > 0 && { tools: toolDefs }),
      // A quick, conversational reply: low effort is the right depth for chat.
      output_config: { effort },
      // Last round: answer now, no more tool calls.
      ...(toolDefs.length > 0 && round === maxRounds && { tool_choice: { type: 'none' } }),
      messages,
    };
    let response;
    try {
      response = SERVER_FALLBACK_MODELS.has(model)
        ? await client.beta.messages.create({
            ...params,
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
          })
        : await client.messages.create(params);
    } catch (error) {
      throw anthropicError(error);
    }

    usage.calls += 1;
    usage.input += response.usage?.input_tokens ?? 0;
    usage.cachedInput += response.usage?.cache_read_input_tokens ?? 0;
    usage.cacheWrite += response.usage?.cache_creation_input_tokens ?? 0;
    usage.output += response.usage?.output_tokens ?? 0;

    if (response.stop_reason === 'refusal') return { text: '', refused: true, usage };
    const text = response.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('')
      .trim();
    const toolUses = response.content.filter((block) => block.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || toolUses.length === 0) return { text, refused: false, usage };

    // Pass the whole turn back (thinking blocks included, unchanged), then every tool result in
    // one user message.
    messages.push({ role: 'assistant', content: response.content });
    const results = [];
    for (const call of toolUses) {
      results.push({
        type: 'tool_result',
        tool_use_id: call.id,
        content: await executeTool(call.name, call.input),
      });
    }
    messages.push({ role: 'user', content: results });
  }
  return { text: '', refused: false, usage };
}

// ---- OpenAI ----

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

async function openaiRequest(body) {
  let response;
  try {
    response = await fetch(OPENAI_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.ai.openaiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new AiProviderError(`Could not reach OpenAI (${error.message})`, { cause: error });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data?.error?.message ?? `HTTP ${response.status}`;
    // OpenAI answers an empty balance with 429 and code "insufficient_quota" (a plain rate limit is also 429).
    if (data?.error?.code === 'insufficient_quota' || data?.error?.type === 'insufficient_quota') {
      throw new AiProviderError(NO_CREDIT_MESSAGE, { code: 'AI_NO_CREDIT', status: response.status });
    }
    const code =
      response.status === 401
        ? 'AI_AUTH'
        : response.status === 404
          ? 'AI_MODEL_UNAVAILABLE'
          : response.status === 429
            ? 'AI_RATE_LIMIT'
            : 'AI_PROVIDER_ERROR';
    throw new AiProviderError(`OpenAI error: ${message}`, { code, status: response.status });
  }
  return data;
}

async function runOpenAi({
  model,
  system,
  history,
  tools,
  executeTool,
  maxRounds,
  maxTokens = MAX_OUTPUT_TOKENS,
}) {
  const usage = emptyUsage();
  const messages = [
    { role: 'system', content: system },
    ...history.map((entry) => ({ role: entry.role, content: entry.text })),
  ];
  const toolDefs = tools.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.schema },
  }));

  for (let round = 0; round <= maxRounds; round += 1) {
    const data = await openaiRequest({
      model,
      messages,
      ...(toolDefs.length > 0 && { tools: toolDefs }),
      ...(toolDefs.length > 0 && round === maxRounds && { tool_choice: 'none' }),
      max_completion_tokens: maxTokens,
    });
    usage.calls += 1;
    const cached = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    usage.input += Math.max(0, (data.usage?.prompt_tokens ?? 0) - cached);
    usage.cachedInput += cached;
    usage.output += data.usage?.completion_tokens ?? 0;

    const choice = data.choices?.[0];
    const message = choice?.message ?? {};
    if (message.refusal) return { text: '', refused: true, usage };
    const calls = message.tool_calls ?? [];
    if (calls.length === 0) return { text: String(message.content ?? '').trim(), refused: false, usage };

    messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: calls });
    for (const call of calls) {
      let input;
      try {
        input = JSON.parse(call.function?.arguments || '{}');
      } catch {
        input = {};
      }
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: await executeTool(call.function?.name, input),
      });
    }
  }
  return { text: '', refused: false, usage };
}

// ---- Shared ----

/** Estimated cost in USD of one run's tokens (provider price lists, constants/ai.js). */
export function costOf(modelKey, usage) {
  const price = aiModel(modelKey)?.price;
  if (!price) return 0;
  const perToken = (perMillion) => perMillion / 1_000_000;
  return (
    usage.input * perToken(price.input) +
    usage.cachedInput * perToken(price.cachedInput) +
    usage.cacheWrite * perToken(price.cacheWrite) +
    usage.output * perToken(price.output)
  );
}

/** Mockable in tests: `mock.method(aiProviders, 'run', …)`. */
export const aiProviders = {
  async run(options) {
    const model = aiModel(options.model);
    if (!model) throw new AiProviderError(`Unknown model ${options.model}`, { code: 'AI_MODEL_UNKNOWN' });
    if (!providerStatus()[model.provider]) {
      throw new AiProviderError(
        model.provider === AI_PROVIDERS.ANTHROPIC
          ? 'No Anthropic API key on the server (ANTHROPIC_API_KEY).'
          : 'No OpenAI API key on the server (OPENAI_API_KEY).',
        { code: 'AI_NO_KEY' },
      );
    }
    return model.provider === AI_PROVIDERS.ANTHROPIC ? runAnthropic(options) : runOpenAi(options);
  },
};
