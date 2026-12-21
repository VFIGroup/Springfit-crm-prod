/**
 * Which in-app notifications also go out by email, and what that email says. Only things a
 * person should act on (or know about) even when they're not in the CRM: returning customers,
 * repeat enquiries and possible duplicates on their leads, lead transfers,
 * changes a manager makes to a field executive's visits or beat plan, tickets assigned to them
 * and overdue tickets. Ticket emails carry the ticket number, customer name and city only.
 * Each lead's new-lead notification stays in-app only, so inboxes don't fill up.
 *
 * A notification may carry `email.days` (not stored): the visits, day by day, for the email to
 * list (a travel plan's schedule). See visitScheduleTemplate.
 */
import { logger } from '#config/logger.js';
import { User } from '#modules/user/user.model.js';
import { emailService } from '#services/email/email.service.js';
import { frontendLinks } from '#utils/frontend-links.js';
import { NOTIFICATION_TYPES } from './notification.model.js';

const openLead = (payload) => ({ buttonLabel: 'Open the lead', link: frontendLinks.lead(payload.lead) });

const EMAILS = {
  [NOTIFICATION_TYPES.LEAD_RETURNED]: (payload) => ({
    ...openLead(payload),
    footnote: 'They dealt with you before, so the new lead came straight to you instead of the rotation.',
  }),
  [NOTIFICATION_TYPES.LEAD_RE_ENQUIRED]: (payload) => ({
    ...openLead(payload),
    footnote:
      'It is the same lead (no duplicate was made). You get at most one of these emails per lead every 12 hours.',
  }),
  [NOTIFICATION_TYPES.LEAD_POSSIBLE_DUPLICATE]: (payload) => ({
    ...openLead(payload),
    footnote: 'If it is the same person, open the lead and press Merge under "Same person".',
  }),
  [NOTIFICATION_TYPES.FEEDBACK_NEW]: (payload) => ({
    buttonLabel: 'Open the feedback',
    link: frontendLinks.page(payload.data?.link ?? '/developer/feedback'),
    footnote:
      'Mark it Seen, Planned, Done or Not now, and reply if you like: the sender sees it under My feedback.',
  }),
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
  [NOTIFICATION_TYPES.VISIT_SCHEDULED]: (payload) => ({
    buttonLabel: 'Open My day',
    link: frontendLinks.page(payload.data?.link ?? '/field'),
  }),
  [NOTIFICATION_TYPES.VISIT_CANCELLED]: (payload) => ({
    buttonLabel: 'Open My day',
    link: frontendLinks.page(payload.data?.link ?? '/field'),
  }),
  [NOTIFICATION_TYPES.BEAT_PLAN_APPROVED]: (payload) => ({
    buttonLabel: 'Open the beat plan',
    link: frontendLinks.page(payload.data?.link ?? '/beat-plans'),
  }),
  [NOTIFICATION_TYPES.BEAT_PLAN_REJECTED]: (payload) => ({
    buttonLabel: 'Open the beat plan',
    link: frontendLinks.page(payload.data?.link ?? '/beat-plans'),
    footnote: 'Make the changes and send it again for approval.',
  }),
  [NOTIFICATION_TYPES.TICKET_ASSIGNED]: (payload) => ({
    buttonLabel: 'Open the ticket',
    link: frontendLinks.page(payload.data?.link ?? '/tickets'),
  }),
  [NOTIFICATION_TYPES.TICKET_VISIT_ASSIGNED]: (payload) => ({
    buttonLabel: 'Open the visit',
    link: frontendLinks.page(payload.data?.link ?? '/field/tickets'),
    footnote: 'The customer’s address and phone are in the CRM, on the visit.',
  }),
  [NOTIFICATION_TYPES.TICKET_VISIT_CHANGED]: (payload) => ({
    buttonLabel: 'Open Ticket visits',
    link: frontendLinks.page(payload.data?.link ?? '/field/tickets'),
  }),
  [NOTIFICATION_TYPES.TICKET_VISIT_REPORTED]: (payload) => ({
    buttonLabel: 'Open the ticket',
    link: frontendLinks.page(payload.data?.link ?? '/tickets'),
  }),
  [NOTIFICATION_TYPES.TICKET_VISIT_MISSED]: (payload) => ({
    buttonLabel: 'Open the ticket',
    link: frontendLinks.page(payload.data?.link ?? '/tickets'),
    footnote: 'Send the visit again for another day, or follow up with the field executive.',
  }),
  [NOTIFICATION_TYPES.TICKET_ESCALATED]: (payload) => ({
    buttonLabel: 'Open the ticket',
    link: frontendLinks.page(payload.data?.link ?? '/tickets'),
    footnote:
      'It has passed its time to resolve. Update the customer, or put it on hold if you are waiting for someone.',
  }),
};

/** One person's email: a day-by-day list of visits when the notification has one, else a short notice. */
function sendTo(person, payload, extra) {
  const days = payload.email?.days;
  if (days?.length) {
    return emailService.sendVisitSchedule(person, {
      heading: payload.title,
      intro: payload.body,
      days,
      more: payload.email.more ?? 0,
      buttonLabel: extra.buttonLabel,
      link: extra.link,
      footnote: extra.footnote,
    });
  }
  return emailService.sendNotice(person, {
    heading: payload.title,
    // A notification can carry longer text for the email only (payload.email.lines).
    lines: (payload.email?.lines ?? [payload.body]).filter(Boolean),
    buttonLabel: extra.buttonLabel,
    link: extra.link,
    footnote: extra.footnote,
  });
}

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
        sendTo(person, payload, extra).catch((error) =>
          logger.error({ err: error, type: payload.type }, 'Notification email failed'),
        ),
      ),
    );
  } catch (error) {
    logger.error({ err: error, type: payload.type }, 'Could not email notification');
  }
}
