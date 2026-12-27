/**
 * Notifications: the ONE place they are created (notify), plus the inbox (list, read, count).
 *
 * notify() stores them and pushes them live to the person's open tabs. To add another channel
 * later (email, push, WhatsApp), add it to notify(); callers don't change.
 */
import { logger } from '#config/logger.js';
import { ApiError } from '#utils/api-error.js';
import { inBackground } from '#utils/background-work.js';
import { paginationMeta, skipFor } from '#utils/pagination.js';
import { publish } from './notification.bus.js';
import { emailNotification } from './notification.email.js';
import { Notification } from './notification.model.js';

const POPULATE = [
  { path: 'actor', select: 'name' },
  { path: 'lead', select: 'name brand' },
  { path: 'transfer', select: 'status' },
];

const idOf = (value) => (value ? String(value._id ?? value) : null);

export function toNotificationDTO(notification) {
  return {
    id: idOf(notification),
    type: notification.type,
    title: notification.title,
    body: notification.body ?? '',
    lead: notification.lead?._id
      ? { id: idOf(notification.lead), name: notification.lead.name, brand: notification.lead.brand }
      : notification.lead
        ? { id: idOf(notification.lead) }
        : null,
    transfer: notification.transfer?._id
      ? { id: idOf(notification.transfer), status: notification.transfer.status }
      : notification.transfer
        ? { id: idOf(notification.transfer) }
        : null,
    actor: notification.actor?._id ? { id: idOf(notification.actor), name: notification.actor.name } : null,
    data: notification.data ?? {},
    readAt: notification.readAt ?? null,
    createdAt: notification.createdAt,
  };
}

export const unreadCount = (userId) => Notification.countDocuments({ user: userId, readAt: null });

/**
 * Sends a notification to one or more people. Never throws: a failed notification must not undo
 * the action that caused it (the lead is still assigned), so problems are logged instead.
 *
 * @param {Array<string|object>} userIds
 * @param {{ type, title, body?, lead?, transfer?, actor?, data?, email? }} payload  `email` is only
 *   used for the email (see notification.email.js), never stored.
 */
export async function notify(userIds, payload) {
  const recipients = [...new Set(userIds.filter(Boolean).map(String))];
  if (recipients.length === 0) return;
  try {
    const docs = await Notification.insertMany(
      recipients.map((user) => ({
        user,
        type: payload.type,
        title: payload.title,
        body: payload.body ?? '',
        lead: payload.lead ?? null,
        transfer: payload.transfer ?? null,
        actor: payload.actor ?? null,
        data: payload.data ?? {},
      })),
    );
    const populated = await Notification.populate(docs, POPULATE);
    await Promise.all(
      populated.map(async (doc) => {
        publish(String(doc.user), {
          type: 'notification',
          notification: toNotificationDTO(doc),
          unreadCount: await unreadCount(doc.user),
        });
      }),
    );
  } catch (error) {
    logger.error({ err: error, type: payload.type }, 'Could not send notification');
  }
  // Some types (lead transfers) also go by email. In the background: the in-app one is enough to go on.
  inBackground(emailNotification(recipients, payload));
}

/** Tells the person's other open tabs that their unread count changed (after reading). */
async function publishCount(userId) {
  publish(String(userId), { type: 'unread_count', unreadCount: await unreadCount(userId) });
}

export async function listNotifications(userId, { page, limit, unread }) {
  const filter = { user: userId, ...(unread && { readAt: null }) };
  const [notifications, total, unreadTotal] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skipFor({ page, limit }))
      .limit(limit)
      .populate(POPULATE)
      .lean(),
    Notification.countDocuments(filter),
    unreadCount(userId),
  ]);
  return {
    notifications: notifications.map(toNotificationDTO),
    unreadCount: unreadTotal,
    pagination: paginationMeta({ page, limit }, total),
  };
}

export async function markRead(userId, notificationId) {
  const result = await Notification.updateOne(
    { _id: notificationId, user: userId },
    { $set: { readAt: new Date() } },
  );
  if (result.matchedCount === 0) throw ApiError.notFound('Notification not found');
  await publishCount(userId);
  return { unreadCount: await unreadCount(userId) };
}

export async function markAllRead(userId) {
  await Notification.updateMany({ user: userId, readAt: null }, { $set: { readAt: new Date() } });
  await publishCount(userId);
  return { unreadCount: 0 };
}

/** Marks the notifications about one transfer as read (e.g. once it has been answered). */
export async function markTransferNotificationsRead(userId, transferId) {
  const result = await Notification.updateMany(
    { user: userId, transfer: transferId, readAt: null },
    { $set: { readAt: new Date() } },
  );
  if (result.modifiedCount > 0) await publishCount(userId);
}
