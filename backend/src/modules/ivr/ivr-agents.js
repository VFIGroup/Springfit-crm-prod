/**
 * MyOperator agents (the people who answer IVR calls) and the CRM person each one is.
 *
 * - Every answered call records its agent (recordAgent). Agents from calls stored before agents
 *   were kept are rebuilt from the calls' "answered by" names (syncAgentsFromHistory).
 * - An agent is matched to a CRM person automatically when their email or phone is the same, or
 *   linked by hand on the IVR desk. Only people who can work leads are matched.
 * - Giving the agent's calls to that person is ivr.service.js's job (it owns the desk's leads).
 */
import { config } from '#config/env.js';
import { leadWorkerRoleIds } from '#modules/lead/round-robin.service.js';
import { User } from '#modules/user/user.model.js';
import { normalizePhone } from '#utils/phone.js';
import { AGENT_MATCHES, IvrAgent } from './ivr-agent.model.js';
import { IvrCall } from './ivr-call.model.js';

const DUPLICATE_KEY = 11000;
const idOf = (value) => (value ? String(value._id ?? value) : null);
const keyFor = (name) => String(name).trim().toLowerCase().replace(/\s+/g, ' ');
const firstWord = (name) => keyFor(name).split(' ')[0];

/**
 * Is this MyOperator agent the Bolna AI? Known by its number (the brand's Bolna number), or by the
 * name we give it there: "AI – Durfi" (docs/ai-calls.md).
 */
function isAiAgent({ name, contact }) {
  if (config.bolna.agents.size === 0) return false;
  const phone = normalizePhone(contact);
  if (phone && [...config.bolna.agents.values()].some((agent) => agent.number === phone)) return true;
  return /^AI\s*[-–—:]/i.test(name ?? '');
}

const PERSON_FIELDS = 'name team otherTeams region';

/** Active people who can work leads (the only ones an agent may be matched to). */
async function workers(filter = {}) {
  return User.find({ ...filter, isActive: true, role: { $in: await leadWorkerRoleIds() } })
    .select(`${PERSON_FIELDS} email phone`)
    .populate('team', 'name brand')
    .lean();
}

/**
 * Stores (or updates) the agent behind answered calls and returns it.
 *
 * @param {{ name: string, uuid?: string, email?: string, contact?: string }} info
 * @param {{ brands?: string[], count?: number, at?: Date, companyId?: string }} seen  calls answered,
 *   when, and the MyOperator account (company id) it came from
 */
export async function recordAgent(info, { brands = [], count = 1, at = new Date(), companyId } = {}) {
  const name = info?.name?.trim();
  if (!name) return null;
  const nameKey = keyFor(name);
  const uuid = info.uuid || null;

  // By MyOperator's id first; else an agent known only by name (older calls) is adopted.
  let agent = uuid ? await IvrAgent.findOne({ uuid }).lean() : null;
  agent ??= await IvrAgent.findOne({ nameKey, ...(uuid ? { uuid: null } : {}) })
    .sort({ createdAt: 1 })
    .lean();

  const set = { name, nameKey };
  if (uuid) set.uuid = uuid;
  if (info.email) set.email = info.email.toLowerCase();
  if (info.contact) set.contact = info.contact;
  if (isAiAgent({ name, contact: info.contact })) set.isAi = true;
  const update = {
    $set: set,
    $addToSet: {
      brands: { $each: brands.filter(Boolean) },
      ...(companyId && { companyIds: companyId }),
    },
    $inc: { answered: count },
    $max: { lastSeenAt: at },
  };
  try {
    if (agent)
      return await IvrAgent.findOneAndUpdate({ _id: agent._id }, update, { returnDocument: 'after' }).lean();
    return (
      await IvrAgent.create({
        ...set,
        brands: brands.filter(Boolean),
        companyIds: companyId ? [companyId] : [],
        answered: count,
        lastSeenAt: at,
      })
    ).toObject();
  } catch (error) {
    if (error.code !== DUPLICATE_KEY || !uuid) throw error;
    // Another call created this agent at the same moment.
    return IvrAgent.findOneAndUpdate({ uuid }, update, { returnDocument: 'after' }).lean();
  }
}

/** The CRM person with the agent's email or phone, if exactly one. */
async function autoMatch(agent) {
  if (agent.email) {
    const byEmail = await workers({ email: agent.email });
    if (byEmail.length === 1) return { user: byEmail[0], by: AGENT_MATCHES.EMAIL };
  }
  const phone = normalizePhone(agent.contact);
  if (phone) {
    const withPhone = await workers({ phone: { $nin: [null, ''] } });
    const byPhone = withPhone.filter((user) => normalizePhone(user.phone) === phone);
    if (byPhone.length === 1) return { user: byPhone[0], by: AGENT_MATCHES.PHONE };
  }
  return null;
}

/**
 * The CRM person an agent is, or null. Matches automatically the first time it can.
 * @returns {Promise<{ user: object, newlyMatched: boolean } | null>}
 */
export async function personForAgent(agent) {
  if (!agent || agent.isAi) return null;
  if (agent.user) {
    const [user] = await workers({ _id: agent.user });
    return user ? { user, newlyMatched: false } : null;
  }
  const match = await autoMatch(agent);
  if (!match) return null;
  const { modifiedCount } = await IvrAgent.updateOne(
    { _id: agent._id, user: null },
    { $set: { user: match.user._id, matchedBy: match.by, linkedAt: new Date() } },
  );
  return { user: match.user, newlyMatched: modifiedCount === 1 };
}

/** Agents for calls stored before agents were kept (by the "answered by" name). Safe to repeat. */
export async function syncAgentsFromHistory() {
  const rows = await IvrCall.aggregate([
    { $match: { agent: null, status: 'answered', answeredBy: { $nin: [null, ''] } } },
    {
      $group: {
        _id: '$answeredBy',
        brands: { $addToSet: '$brand' },
        count: { $sum: 1 },
        last: { $max: '$startedAt' },
      },
    },
  ]);
  for (const row of rows) {
    const agent = await recordAgent(
      { name: row._id },
      { brands: row.brands, count: row.count, at: row.last },
    );
    if (agent) await IvrCall.updateMany({ agent: null, answeredBy: row._id }, { $set: { agent: agent._id } });
  }
  return rows.length;
}

/** Every agent with who they are in the CRM, and likely people for those not linked yet. */
export async function listAgents({ waitingFor } = {}) {
  const [agents, people] = await Promise.all([
    IvrAgent.find({}).sort({ answered: -1, name: 1 }).populate('user', 'name').lean(),
    workers(),
  ]);
  return Promise.all(
    agents.map(async (agent) => {
      const word = firstWord(agent.name);
      const suggestions =
        agent.user || agent.isAi
          ? []
          : people
              .filter((person) => firstWord(person.name) === word)
              .slice(0, 3)
              .map((person) => ({ id: idOf(person), name: person.name, team: person.team?.name ?? null }));
      return {
        id: idOf(agent),
        name: agent.name,
        email: agent.email ?? null,
        brands: agent.brands ?? [],
        answered: agent.answered ?? 0,
        lastSeenAt: agent.lastSeenAt ?? null,
        user: agent.user ? { id: idOf(agent.user), name: agent.user.name } : null,
        matchedBy: agent.matchedBy ?? null,
        isAi: Boolean(agent.isAi),
        suggestions,
        waiting: waitingFor ? await waitingFor(agent._id) : 0,
      };
    }),
  );
}

/** People an agent can be linked to. */
export async function listLinkablePeople() {
  const people = await workers();
  return people
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((person) => ({ id: idOf(person), name: person.name, team: person.team?.name ?? null }));
}

/** An active lead worker by id (for linking), or null. */
export async function linkablePerson(userId) {
  const [user] = await workers({ _id: userId });
  return user ?? null;
}
