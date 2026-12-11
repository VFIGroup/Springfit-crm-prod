import { Router } from 'express';
import { PERMISSIONS } from '#constants/permissions.js';
import { authenticate } from '#middlewares/authenticate.js';
import { requirePermission } from '#middlewares/authorize.js';
import { authLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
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
router.post('/:id/welcome-email', canManageUsers, validate(userIdSchema), userController.sendWelcome);

export default router;
