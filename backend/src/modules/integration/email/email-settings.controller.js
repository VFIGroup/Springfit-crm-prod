/** Admin → Integrations → Email: is sending set up, and does it work? */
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
  body: z.object({ passwordChangeCode: z.boolean() }).strict(),
};

/** Turns the emailed code for password changes on or off. Only on when email works. */
export async function updateSecurity(req, res) {
  const { passwordChangeCode } = req.body;
  if (passwordChangeCode && !emailService.status().enabled) {
    throw ApiError.badRequest('Set up email first: nobody could receive their code.', { code: 'EMAIL_OFF' });
  }
  const before = await getSecuritySettings();
  await SecuritySettings.updateOne(
    { key: 'security' },
    { $set: { passwordChangeCode, updatedBy: req.user.id } },
    { upsert: true },
  );
  if (before.passwordChangeCode !== passwordChangeCode) {
    await recordAudit({
      actor: req.user,
      action: AUDIT_ACTIONS.SECURITY_SETTINGS_UPDATE,
      target: { type: 'settings', id: null },
      changes: { passwordChangeCode: { from: before.passwordChangeCode, to: passwordChangeCode } },
      requestInfo: getRequestInfo(req),
    });
  }
  sendSuccess(res, {
    message: passwordChangeCode
      ? 'Password changes now need a code sent by email'
      : 'Password changes no longer need an emailed code',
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
