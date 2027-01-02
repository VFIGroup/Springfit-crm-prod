/** A pretend Bolna for tests: globalThis.fetch answers for its API, and remembers what was asked. */
import { mock } from 'node:test';

export const BOLNA_URL = 'https://bolna.example';
export const BOLNA_KEY = 'b'.repeat(40);
export const WEBHOOK_KEY = 'w'.repeat(40);
export const AGENTS = {
  durfi: {
    in: '11111111-1111-4111-8111-111111111111',
    number: '+918000000001',
    out: '22222222-2222-4222-8222-222222222222',
  },
  serta: {
    in: '33333333-3333-4333-8333-333333333333',
    number: '+918000000002',
    out: '44444444-4444-4444-8444-444444444444',
  },
};
export const bolnaEnv = (mode = 'off') => ({
  BOLNA_API_KEY: BOLNA_KEY,
  BOLNA_WEBHOOK_KEY: WEBHOOK_KEY,
  BOLNA_API_URL: BOLNA_URL,
  BOLNA_MODE: mode,
  BOLNA_AGENTS: Object.entries(AGENTS)
    .map(([brand, a]) => `${brand}=${a.in}|${a.number}|${a.out}`)
    .join(', '),
});

let counter = 0;
const answer = (value, choice = null) => ({ subjective: value, objective: choice, status: 'completed' });

/** One Bolna call, as GET /executions/{id} returns it. */
export function execution({
  brand = 'durfi',
  incoming = true,
  caller = null,
  startedAt = new Date(),
  seconds = 60,
  status = 'completed',
  spoke = true,
  answers = {},
  ref,
  ...more
} = {}) {
  counter += 1;
  return {
    id: `aaaaaaaa-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    agent_id: incoming ? AGENTS[brand].in : AGENTS[brand].out,
    status,
    termination_reason: 'user_hung_up',
    conversation_duration: seconds,
    created_at: startedAt.toISOString(),
    initiated_at: startedAt.toISOString().replace('Z', ''), // Bolna leaves the time zone off
    user_number: caller,
    agent_number: AGENTS[brand].number,
    transcript: spoke
      ? 'assistant: Hello, this is the AI assistant.\nuser: Hi, my number is 98765 43210\n'
      : 'assistant: Hello?\n',
    summary: 'Wants a queen mattress. Call 9876543210.',
    extracted_data: {
      Call: Object.fromEntries(
        Object.entries(answers).map(([name, value]) => [
          name,
          Array.isArray(value) ? answer(...value) : answer(value),
        ]),
      ),
    },
    telephony_data: {
      duration: seconds,
      call_type: incoming ? 'inbound' : 'outbound',
      recording_url: `${BOLNA_URL}/recordings/call/${counter}`,
    },
    total_cost: 8,
    context_details: { recipient_data: ref ? { crm_ref: ref } : {} },
    ...more,
  };
}

/** Starts answering. `place` decides what POST /call does. */
export function fakeBolna() {
  const bolna = { calls: new Map(), placed: [], asked: [], place: null };
  bolna.add = (call) => (bolna.calls.set(call.id, call), call);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.origin !== BOLNA_URL) throw new Error(`unexpected fetch ${url.origin}`);
    bolna.asked.push({ path: url.pathname, authorization: init.headers?.Authorization });
    if (url.pathname === '/call') {
      const body = JSON.parse(init.body);
      bolna.placed.push(body);
      if (bolna.place) return bolna.place(body, json);
      const call = bolna.add(
        execution({
          incoming: false,
          status: 'queued',
          caller: body.recipient_phone_number,
          ref: body.user_data.crm_ref,
        }),
      );
      return json({ message: 'done', status: 'queued', execution_id: call.id });
    }
    if (/^\/call\/[^/]+\/stop$/.test(url.pathname)) return json({ status: 'stopped' });
    if (url.pathname === '/user/me') return json({ wallet: 42.5 });
    if (url.pathname.endsWith('/executions')) {
      return json({ data: [...bolna.calls.values()].map(({ id, status }) => ({ id, status })) });
    }
    if (url.pathname.startsWith('/recordings/')) {
      return new Response('audio', { headers: { 'content-type': 'audio/mpeg' } });
    }
    const call = bolna.calls.get(url.pathname.split('/').at(-1));
    return call ? json(call) : json({ message: 'not found' }, 404);
  });
  return bolna;
}
