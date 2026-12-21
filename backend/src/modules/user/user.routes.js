import express, { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { authLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import { sendSuccess } from '#utils/api-response.js';
import { getRequestInfo } from '#utils/request.js';
import * as photos from './profile-photo.service.js';
import * as userController from './user.controller.js';
import {
  createUserSchema,
  listUsersSchema,
  resetUserPasswordSchema,
  updateMeSchema,
  updateUserSchema,
  userIdSchema,
} from './user.validation.js';

const router = Router();
const canViewUsers = requirePermission(PERMISSIONS.USER_VIEW);
const canManageUsers = requirePermission(PERMISSIONS.USER_MANAGE);

// Every /users route requires a logged-in user.
router.use(authenticate);

// Own profile (declared before /:id so "me" isn't treated as an id)
router.get('/me', userController.getMe);
router.patch('/me', validate(updateMeSchema), userController.updateMe);

// Profile photos: your own (set, change, remove), and links to everyone's for the screen.
router.get('/photos', async (_req, res) => sendSuccess(res, { data: await photos.photoLinks() }));
router.post(
  '/me/photo',
  express.raw({ type: photos.PHOTO_TYPES, limit: photos.PHOTO_MAX_BYTES + 1024 }),
  async (req, res) => {
    sendSuccess(res, { message: 'Photo saved', data: await photos.setOwnPhoto(req.user, req.body) });
  },
);
router.delete('/me/photo', async (req, res) => {
  sendSuccess(res, { message: 'Photo removed', data: await photos.removeOwnPhoto(req.user) });
});

// Managing users: results and actions are limited to the caller's scope
router.get('/', canViewUsers, validate(listUsersSchema), userController.listUsers);
router.post('/', canManageUsers, validate(createUserSchema), userController.createUser);
router.get('/:id', canViewUsers, validate(userIdSchema), userController.getUser);
router.patch('/:id', canManageUsers, validate(updateUserSchema), userController.updateUser);
router.post(
  '/:id/reset-password',
  canManageUsers,
  // Limits guessing the admin's password through this endpoint.
  authLimiter,
  validate(resetUserPasswordSchema),
  userController.resetUserPassword,
);
router.delete('/:id/photo', canManageUsers, validate(userIdSchema), async (req, res) => {
  const result = await photos.removeUserPhoto(req.user, req.params.id, getRequestInfo(req));
  sendSuccess(res, { message: 'Photo removed', data: result });
});
router.post('/:id/welcome-email', canManageUsers, validate(userIdSchema), userController.sendWelcome);

export default router;
