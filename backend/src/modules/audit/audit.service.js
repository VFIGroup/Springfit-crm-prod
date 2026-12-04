import { paginationMeta, skipFor } from '#utils/pagination.js';
import { AuditLog } from './audit-log.model.js';

const MAX_USER_AGENT_LENGTH = 512;

/**
 * Records an action. Awaited by callers on purpose: if the audit entry can't be written,
 * the request fails rather than letting an unlogged action through.
 *
 * @param {object} entry
 * @param {{ id: string } | null} entry.actor  Who did it (null for system actions)
 * @param {string} entry.action                One of AUDIT_ACTIONS
 * @param {{ type: string, id: unknown }} [entry.target]
 * @param {object} [entry.changes]
 * @param {{ ip?: string, userAgent?: string }} [entry.requestInfo]
 */
export async function recordAudit({ actor, action, target, changes, requestInfo }) {
  await AuditLog.create({
    actor: actor?.id ?? null,
    action,
    targetType: target?.type,
    targetId: target?.id,
    changes,
    ip: requestInfo?.ip,
    userAgent: requestInfo?.userAgent?.slice(0, MAX_USER_AGENT_LENGTH),
  });
}

const comparable = (value) =>
  Array.isArray(value) ? JSON.stringify([...value].map(String).sort()) : String(value ?? '');

/** `{ field: { from, to } }` for every field whose value differs between two plain objects. */
export function diffChanges(before, after) {
  const changes = {};
  for (const field of Object.keys(after)) {
    if (comparable(before[field]) !== comparable(after[field])) {
      changes[field] = { from: before[field] ?? null, to: after[field] ?? null };
    }
  }
  return changes;
}

export async function listAuditLogs({ page, limit, action, actorId, targetId, from, to }) {
  const filter = {};
  if (action) filter.action = action;
  if (actorId) filter.actor = actorId;
  if (targetId) filter.targetId = targetId;
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = from;
    if (to) filter.createdAt.$lte = to;
  }

  const [logs, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate('actor', 'name email'),
    AuditLog.countDocuments(filter),
  ]);

  return { logs, pagination: paginationMeta({ page, limit }, total) };
}
