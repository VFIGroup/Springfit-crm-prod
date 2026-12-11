/**
 * Controllers only translate HTTP <-> service calls. No business logic here.
 * Express 5 forwards errors thrown in async handlers to the error handler automatically.
 */
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import * as userService from './user.service.js';

export async function getMe(req, res) {
  const user = await userService.getUserById(req.user.id);
  sendSuccess(res, { data: { user, permissions: [...req.user.permissions].sort() } });
}

export async function updateMe(req, res) {
  const user = await userService.updateProfile(req.user.id, req.body);
  sendSuccess(res, { message: 'Profile updated successfully', data: { user } });
}

export async function listUsers(req, res) {
  const result = await userService.listUsers(req.user, req.query);
  sendSuccess(res, { data: result });
}

export async function getUser(req, res) {
  const user = await userService.getUserForActor(req.user, req.params.id);
  sendSuccess(res, { data: { user } });
}

export async function createUser(req, res) {
  const { user, welcomeEmail } = await userService.createUser(req.user, req.body, getRequestInfo(req));
  sendSuccess(res, {
    statusCode: 201,
    message:
      welcomeEmail === 'sent'
        ? 'User created. We emailed them a link to set their password.'
        : 'User created. Share their email and temporary password with them.',
    data: { user, welcomeEmail },
  });
}

export async function sendWelcome(req, res) {
  const { email } = await userService.sendWelcome(req.user, req.params.id, getRequestInfo(req));
  sendSuccess(res, { message: `Welcome email sent to ${email}` });
}

export async function updateUser(req, res) {
  const user = await userService.updateUser(req.user, req.params.id, req.body, getRequestInfo(req));
  sendSuccess(res, { message: 'User updated', data: { user } });
}

export async function resetUserPassword(req, res) {
  await userService.resetUserPassword(req.user, req.params.id, req.body, getRequestInfo(req));
  sendSuccess(res, {
    message:
      'Password reset. Share the new temporary password with the user; they will be asked to change it.',
  });
}
