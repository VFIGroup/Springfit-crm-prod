/**
 * Which in-app notifications also go out by email, and what that email says. Only things a
 * person should act on (or know about) even when they're not in the CRM: lead transfers.
 * Each lead's new-lead notification stays in-app only, so inboxes don't fill up.
 */
import { logger } from '#config/logger.js';
import { User } from '#modules/user/user.model.js';
import { emailService } from '#services/email/email.service.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { NOTIFICATION_TYPES } from './notification.model.js';

const EMAILS = {
  [NOTIFICATION_TYPES.TRANSFER_REQUESTED]: () => ({
    buttonLabel: 'Accept or decline',
    link: frontendLinks.notifications(),
    footnote: 'If nobody answers, the request expires after 48 hours and the lead stays where it is.',
  }),
  [NOTIFICATION_TYPES.TRANSFER_ACCEPTED]: (payload) => ({
    buttonLabel: 'Open the lead',
    link: frontendLinks.lead(payload.lead),
  }),
  [NOTIFICATION_TYPES.TRANSFER_DECLINED]: (payload) => ({
    buttonLabel: 'Open the lead',
    link: frontendLinks.lead(payload.lead),
  }),
  [NOTIFICATION_TYPES.TRANSFER_CANCELLED]: (payload) => ({
    buttonLabel: 'Open the lead',
    link: frontendLinks.lead(payload.lead),
  }),
  [NOTIFICATION_TYPES.TRANSFER_EXPIRED]: (payload) => ({
    buttonLabel: 'Open the lead',
    link: frontendLinks.lead(payload.lead),
  }),
};

/** Emails the notification to each recipient, if its type is one that goes by email. Never throws. */
export async function emailNotification(recipientIds, payload) {
  const build = EMAILS[payload.type];
  if (!build) return;
  try {
    const people = await User.find({ _id: { $in: recipientIds }, isActive: true })
      .select('name email')
      .lean();
    const extra = build(payload);
    await Promise.all(
      people.map((person) =>
        emailService
          .sendNotice(person, {
            heading: payload.title,
            lines: [payload.body].filter(Boolean),
            buttonLabel: extra.buttonLabel,
            link: extra.link,
            footnote: extra.footnote,
          })
          .catch((error) => logger.error({ err: error, type: payload.type }, 'Notification email failed')),
      ),
    );
  } catch (error) {
    logger.error({ err: error, type: payload.type }, 'Could not email notification');
  }
}
