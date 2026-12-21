/** Developer → Integrations → Email: is sending set up, and does it work? */
import { z } from 'zod';
import { logger } from '#config/logger.js';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { SecuritySettings, getSecuritySettings } from '#modules/auth/security-settings.model.js';
import { User } from '#modules/user/user.model.js';
import { emailService } from '#services/email/email.service.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';

export async function getStatus(_req, res) {
  sendSuccess(res, { data: { email: emailService.status(), security: await getSecuritySettings() } });
}

export const updateSecuritySchema = {
  body: z
    .object({ passwordChangeCode: z.boolean().optional(), emailSignIn: z.boolean().optional() })
    .strict()
    .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to change' }),
};

const SWITCH_MESSAGES = {
  passwordChangeCode: [
    'Password changes now need a code sent by email',
    'Password changes no longer need an emailed code',
  ],
  emailSignIn: [
    'People can now sign in with a code sent to their email',
    'Signing in with an email code is switched off',
  ],
};

/** Turns the sign-in security switches on or off. They only go on while email works. */
export async function updateSecurity(req, res) {
  const updates = req.body;
  if (Object.values(updates).some(Boolean) && !emailService.status().enabled) {
    throw ApiError.badRequest('Set up email first: nobody could receive their code.', { code: 'EMAIL_OFF' });
  }
  const before = await getSecuritySettings();
  await SecuritySettings.updateOne(
    { key: 'security' },
    { $set: { ...updates, updatedBy: req.user.id } },
    { upsert: true },
  );
  const changes = {};
  for (const [field, to] of Object.entries(updates)) {
    if (before[field] !== to) changes[field] = { from: before[field], to };
  }
  if (Object.keys(changes).length) {
    await recordAudit({
      actor: req.user,
      action: AUDIT_ACTIONS.SECURITY_SETTINGS_UPDATE,
      target: { type: 'settings', id: null },
      changes,
      requestInfo: getRequestInfo(req),
    });
  }
  const [field, value] = Object.entries(updates)[0];
  sendSuccess(res, {
    message: SWITCH_MESSAGES[field][value ? 0 : 1],
    data: { security: await getSecuritySettings() },
  });
}

/** Sends a test email to the signed-in admin's own address (never to anyone else). */
export async function sendTest(req, res) {
  if (!emailService.status().enabled) {
    throw ApiError.badRequest('Email isn’t set up yet. Add the SMTP settings on the server first.', {
      code: 'EMAIL_OFF',
    });
  }
  const me = await User.findById(req.user.id).select('name email').lean();
  try {
    await emailService.sendTest(me);
  } catch (error) {
    // SMTP errors can be long and technical; the admin gets the gist, the logs get the rest.
    logger.error({ err: error }, 'Test email failed');
    throw new ApiError(502, `Sending failed: ${String(error.message ?? error).slice(0, 200)}`, {
      code: 'EMAIL_FAILED',
    });
  }
  sendSuccess(res, { message: `Test email sent to ${me.email}`, data: { to: me.email } });
}
