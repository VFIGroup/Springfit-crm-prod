/** Admin → Integrations → Email: is sending set up, and does it work? */
import { logger } from '#config/logger.js';
import { User } from '#modules/user/user.model.js';
import { emailService } from '#services/email/email.service.js';
import { ApiError } from '#utils/api-error.js';
import { sendSuccess } from '#utils/api-response.js';

export function getStatus(_req, res) {
  sendSuccess(res, { data: { email: emailService.status() } });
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
