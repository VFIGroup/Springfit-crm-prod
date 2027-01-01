/**
 * Transfer requests: a lead's owner asks a teammate to take the lead over; it only moves once the
 * teammate accepts. Managers who can assign leads don't need this (they reassign directly).
 *
 * Rules:
 *  - only the lead's current owner can ask, for an open lead, to an active teammate who can work leads
 *  - one pending request per lead; it expires after TRANSFER_EXPIRY_MS
 *  - accepting re-checks the lead is still the sender's and still open, atomically
 *  - reassigning or closing the lead cancels its pending request
 */
import { LEAD_BRANDS } from '#constants/leads.js';
import { NOTIFICATION_TYPES } from '#modules/notification/notification.model.js';
import { markTransferNotificationsRead, notify } from '#modules/notification/notification.service.js';
import { inAnyTeam, inTeam, teamIdsOf } from '#modules/user/user-teams.js';
import { User } from '#modules/user/user.model.js';
import { ApiError } from '#utils/api-error.js';
import { LEAD_ACTIVITY_TYPES, LeadActivity } from './lead-activity.model.js';
import { findLeadInScope } from './lead.access.js';
import { Lead } from './lead.model.js';
import {
  LeadTransfer,
  TRANSFER_CANCEL_REASONS,
  TRANSFER_EXPIRY_MS,
  TRANSFER_STATUSES,
} from './lead-transfer.model.js';
import { leadWorkerRoleIds } from './round-robin.service.js';

const DUPLICATE_KEY = 11000;
const LIST_LIMIT = 50;

const sameId = (a, b) => String(a ?? '') === String(b ?? '');
const brandLabel = (key) => LEAD_BRANDS.find((brand) => brand.key === key)?.label ?? key;
const person = (user) => (user ? { id: String(user._id ?? user.id), name: user.name } : null);

const TRANSFER_POPULATE = [
  { path: 'from', select: 'name' },
  { path: 'to', select: 'name' },
  { path: 'lead', select: 'name brand interest status source phoneMasked isOpen' },
];

/** A request as the client sees it. The lead summary has the masked phone only. */
export function toTransferDTO(transfer) {
  const lead = transfer.lead;
  return {
    id: String(transfer._id),
    status: transfer.status,
    cancelReason: transfer.cancelReason ?? null,
    note: transfer.note ?? '',
    from: person(transfer.from),
    to: person(transfer.to),
    lead: lead?._id
      ? {
          id: String(lead._id),
          name: lead.name,
          brand: lead.brand,
          interest: lead.interest ?? '',
          status: lead.status,
          source: lead.source,
          phone: lead.phoneMasked,
          isOpen: lead.isOpen,
        }
      : { id: String(lead) },
    createdAt: transfer.createdAt,
    expiresAt: transfer.expiresAt,
    respondedAt: transfer.respondedAt ?? null,
  };
}

async function activity(leadId, type, actorId, data) {
  await LeadActivity.create({ lead: leadId, type, actor: actorId ?? null, data });
}

const notPending = (transfer) => {
  const messages = {
    [TRANSFER_STATUSES.ACCEPTED]: 'This request was already accepted.',
    [TRANSFER_STATUSES.DECLINED]: 'This request was already declined.',
    [TRANSFER_STATUSES.CANCELLED]: 'This request was withdrawn.',
    [TRANSFER_STATUSES.EXPIRED]: 'This request has expired.',
  };
  return ApiError.conflict(messages[transfer.status] ?? 'This request is no longer pending.', {
    code: 'TRANSFER_NOT_PENDING',
    details: [{ field: 'status', message: transfer.status }],
  });
};

// ---------------------------------------------------------------------------
// Expiry

/**
 * Marks overdue pending requests as expired and tells the senders. Runs before every read and
 * answer (so nobody can act on an expired request), and periodically from the server.
 */
export async function expireStaleTransfers(now = new Date()) {
  const stale = await LeadTransfer.find({ status: TRANSFER_STATUSES.PENDING, expiresAt: { $lte: now } })
    .limit(500)
    .populate(TRANSFER_POPULATE)
    .lean();
  for (const transfer of stale) {
    const expired = await LeadTransfer.findOneAndUpdate(
      { _id: transfer._id, status: TRANSFER_STATUSES.PENDING },
      { $set: { status: TRANSFER_STATUSES.EXPIRED, respondedAt: now } },
    );
    if (!expired) continue; // answered at the same moment
    await activity(transfer.lead._id, LEAD_ACTIVITY_TYPES.TRANSFER_EXPIRED, null, {
      from: person(transfer.from),
      to: person(transfer.to),
    });
    await notify([transfer.from._id], {
      type: NOTIFICATION_TYPES.TRANSFER_EXPIRED,
      title: `${transfer.to.name} didn't answer your transfer request`,
      body: `${transfer.lead.name} stays with you.`,
      lead: transfer.lead._id,
      transfer: transfer._id,
      actor: transfer.to._id,
    });
    await markTransferNotificationsRead(transfer.to._id, transfer._id);
  }
  return stale.length;
}

// ---------------------------------------------------------------------------
// Asking

/** The teams this person is in (their main one and any others). */
const myTeamIds = async (actor) =>
  actor.teamId ? teamIdsOf(await User.findById(actor.id).select('team otherTeams').lean()) : [];

/** Teammates this person can send a lead to (active, in a team of theirs, can work leads, not themselves). */
export async function transferTargets(actor) {
  if (!actor.teamId) return [];
  const users = await User.find({
    _id: { $ne: actor.id },
    ...inAnyTeam(await myTeamIds(actor)),
    isActive: true,
    role: { $in: await leadWorkerRoleIds() },
  })
    .sort({ name: 1 })
    .select('name title')
    .lean();
  return users.map((user) => ({ id: String(user._id), name: user.name, title: user.title ?? null }));
}

export async function requestTransfer(actor, leadId, { toUserId, note }) {
  const lead = await findLeadInScope(actor, leadId);
  if (!sameId(lead.assignedTo, actor.id)) {
    throw ApiError.forbidden('Only the person a lead is assigned to can transfer it.', {
      code: 'NOT_LEAD_OWNER',
    });
  }
  if (!lead.isOpen) {
    throw ApiError.badRequest("Closed leads can't be transferred.", { code: 'LEAD_CLOSED' });
  }
  if (!actor.teamId) {
    throw ApiError.badRequest("You're not in a team, so there's nobody to transfer to. Ask a manager.", {
      code: 'NO_TEAM',
    });
  }
  if (sameId(toUserId, actor.id)) {
    throw ApiError.badRequest('Choose a teammate, not yourself.', { code: 'INVALID_TRANSFER_TARGET' });
  }
  const teamIds = await myTeamIds(actor);
  const target = await User.findOne({
    _id: toUserId,
    ...inAnyTeam(teamIds),
    isActive: true,
    role: { $in: await leadWorkerRoleIds() },
  })
    .select('name team otherTeams')
    .lean();
  if (!target) {
    throw ApiError.badRequest('That person is not an active member of your team who can take leads.', {
      code: 'INVALID_TRANSFER_TARGET',
    });
  }

  // The team they share: the lead's own when both are in it.
  const shared = teamIds.filter((id) => teamIdsOf(target).includes(id));
  const team = shared.find((id) => sameId(id, lead.team)) ?? shared[0];

  await expireStaleTransfers();
  let transfer;
  try {
    transfer = await LeadTransfer.create({
      lead: lead._id,
      from: actor.id,
      to: target._id,
      team,
      note: note ?? '',
      expiresAt: new Date(Date.now() + TRANSFER_EXPIRY_MS),
    });
  } catch (error) {
    if (error.code !== DUPLICATE_KEY) throw error;
    throw ApiError.conflict('This lead already has a transfer request waiting for an answer.', {
      code: 'TRANSFER_PENDING',
    });
  }

  await activity(lead._id, LEAD_ACTIVITY_TYPES.TRANSFER_REQUESTED, actor.id, {
    from: { id: actor.id, name: actor.name },
    to: person(target),
    ...(note && { note }),
  });
  await notify([target._id], {
    type: NOTIFICATION_TYPES.TRANSFER_REQUESTED,
    title: `${actor.name} wants to transfer a lead to you`,
    body: `${lead.name} · ${brandLabel(lead.brand)}${note ? ` — “${note}”` : ''}`,
    lead: lead._id,
    transfer: transfer._id,
    actor: actor.id,
  });

  await transfer.populate(TRANSFER_POPULATE);
  return toTransferDTO(transfer);
}

// ---------------------------------------------------------------------------
// Answering

/** Claims a pending request for an answer (atomic), or explains why it can't be answered. */
async function claim(actor, transferId, role, status, extra = {}) {
  await expireStaleTransfers();
  const filter = { _id: transferId, status: TRANSFER_STATUSES.PENDING, [role]: actor.id };
  const claimed = await LeadTransfer.findOneAndUpdate(
    filter,
    { $set: { status, respondedAt: new Date(), ...extra } },
    { returnDocument: 'after' },
  ).populate(TRANSFER_POPULATE);
  if (claimed) return claimed;

  const existing = await LeadTransfer.findById(transferId).lean();
  if (!existing || !sameId(existing[role], actor.id)) throw ApiError.notFound('Transfer request not found');
  throw notPending(existing);
}

export async function acceptTransfer(actor, transferId) {
  const transfer = await claim(actor, transferId, 'to', TRANSFER_STATUSES.ACCEPTED);
  const now = new Date();

  // The lead must still be the sender's and open; and the accepter still in the same team.
  const inMain = sameId(actor.teamId, transfer.team);
  const member = inMain || (await User.exists({ _id: actor.id, ...inTeam(transfer.team) }));
  const moved =
    member &&
    (await Lead.findOneAndUpdate(
      { _id: transfer.lead._id, assignedTo: transfer.from._id, isOpen: true },
      {
        $set: {
          assignedTo: actor.id,
          team: transfer.team,
          region: inMain ? (actor.regionId ?? null) : null,
          assignedAt: now,
          assignedBy: transfer.from._id,
          lastActivityAt: now,
        },
      },
    ));
  if (!moved) {
    await LeadTransfer.updateOne(
      { _id: transfer._id },
      { $set: { status: TRANSFER_STATUSES.CANCELLED, cancelReason: TRANSFER_CANCEL_REASONS.LEAD_CHANGED } },
    );
    await markTransferNotificationsRead(actor.id, transfer._id);
    throw ApiError.conflict(
      'This lead was reassigned or closed in the meantime, so it can no longer be transferred.',
      {
        code: 'TRANSFER_LEAD_CHANGED',
      },
    );
  }

  await activity(transfer.lead._id, LEAD_ACTIVITY_TYPES.TRANSFERRED, actor.id, {
    from: person(transfer.from),
    to: { id: actor.id, name: actor.name },
  });
  await markTransferNotificationsRead(actor.id, transfer._id);
  await notify([transfer.from._id], {
    type: NOTIFICATION_TYPES.TRANSFER_ACCEPTED,
    title: `${actor.name} accepted your transfer`,
    body: `${transfer.lead.name} is now with ${actor.name}.`,
    lead: transfer.lead._id,
    transfer: transfer._id,
    actor: actor.id,
  });
  return toTransferDTO(transfer);
}

export async function declineTransfer(actor, transferId) {
  const transfer = await claim(actor, transferId, 'to', TRANSFER_STATUSES.DECLINED);
  await activity(transfer.lead._id, LEAD_ACTIVITY_TYPES.TRANSFER_DECLINED, actor.id, {
    from: person(transfer.from),
    to: { id: actor.id, name: actor.name },
  });
  await markTransferNotificationsRead(actor.id, transfer._id);
  await notify([transfer.from._id], {
    type: NOTIFICATION_TYPES.TRANSFER_DECLINED,
    title: `${actor.name} declined your transfer`,
    body: `${transfer.lead.name} stays with you.`,
    lead: transfer.lead._id,
    transfer: transfer._id,
    actor: actor.id,
  });
  return toTransferDTO(transfer);
}

export async function cancelTransfer(actor, transferId) {
  const transfer = await claim(actor, transferId, 'from', TRANSFER_STATUSES.CANCELLED, {
    cancelReason: TRANSFER_CANCEL_REASONS.SENDER,
  });
  await activity(transfer.lead._id, LEAD_ACTIVITY_TYPES.TRANSFER_CANCELLED, actor.id, {
    from: { id: actor.id, name: actor.name },
    to: person(transfer.to),
    reason: TRANSFER_CANCEL_REASONS.SENDER,
  });
  await markTransferNotificationsRead(transfer.to._id, transfer._id);
  await notify([transfer.to._id], {
    type: NOTIFICATION_TYPES.TRANSFER_CANCELLED,
    title: `${actor.name} withdrew a transfer request`,
    body: `${transfer.lead.name} stays with ${actor.name}.`,
    lead: transfer.lead._id,
    transfer: transfer._id,
    actor: actor.id,
  });
  return toTransferDTO(transfer);
}

/**
 * Cancels pending requests on these leads because they were reassigned or closed, and tells the
 * people who were asked. Called by assignment and status changes.
 */
export async function cancelPendingTransfers(leadIds, reason, actorId = null) {
  if (!leadIds?.length) return;
  const pending = await LeadTransfer.find({ lead: { $in: leadIds }, status: TRANSFER_STATUSES.PENDING })
    .populate(TRANSFER_POPULATE)
    .lean();
  for (const transfer of pending) {
    const cancelled = await LeadTransfer.findOneAndUpdate(
      { _id: transfer._id, status: TRANSFER_STATUSES.PENDING },
      { $set: { status: TRANSFER_STATUSES.CANCELLED, cancelReason: reason, respondedAt: new Date() } },
    );
    if (!cancelled) continue;
    await activity(transfer.lead._id, LEAD_ACTIVITY_TYPES.TRANSFER_CANCELLED, actorId, {
      from: person(transfer.from),
      to: person(transfer.to),
      reason,
    });
    await markTransferNotificationsRead(transfer.to._id, transfer._id);
    await notify([transfer.to._id, transfer.from._id], {
      type: NOTIFICATION_TYPES.TRANSFER_CANCELLED,
      title: 'A transfer request was cancelled',
      body:
        reason === TRANSFER_CANCEL_REASONS.CLOSED
          ? `${transfer.lead.name} was closed.`
          : `${transfer.lead.name} was reassigned by a manager.`,
      lead: transfer.lead._id,
      transfer: transfer._id,
    });
  }
}

// ---------------------------------------------------------------------------
// Reading

/** Requests sent to me (incoming) or by me (outgoing), newest first. */
export async function listTransfers(actor, { box, status }) {
  await expireStaleTransfers();
  const filter = box === 'outgoing' ? { from: actor.id } : { to: actor.id };
  if (status) filter.status = status;
  const transfers = await LeadTransfer.find(filter)
    .sort({ createdAt: -1 })
    .limit(LIST_LIMIT)
    .populate(TRANSFER_POPULATE)
    .lean();
  return { transfers: transfers.map(toTransferDTO) };
}

/** The pending request on a lead, if any (shown in the lead's panel). */
export async function pendingTransferFor(leadId) {
  await expireStaleTransfers();
  const transfer = await LeadTransfer.findOne({ lead: leadId, status: TRANSFER_STATUSES.PENDING })
    .populate(TRANSFER_POPULATE)
    .lean();
  return transfer ? toTransferDTO(transfer) : null;
}
