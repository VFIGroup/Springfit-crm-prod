import { Router } from 'express';
import { authenticate } from '#middlewares/authenticate.js';
import { authLimiter, codeLimiter, emailLimiter, loginLimiter } from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import * as authController from './auth.controller.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
} from './auth.validation.js';

const router = Router();

// Auth responses contain tokens: browsers and proxies must never cache them.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Public. There is no signup: admins create accounts (POST /users).
router.post('/login', loginLimiter, validate(loginSchema), authController.login);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
// Whether the "forgot password" email works, so the page can offer it or say to ask an admin.
router.get('/options', authController.options);
// Email-based reset: works once SMTP is configured.
router.post('/forgot-password', emailLimiter, validate(forgotPasswordSchema), authController.forgotPassword);
router.post('/reset-password', authLimiter, validate(resetPasswordSchema), authController.resetPassword);

// Logged-in users
router.post('/logout-all', authenticate, authController.logoutAllDevices);
// Emails a 6-digit code that the change below then needs (when that's switched on).
router.post('/change-password/code', authenticate, codeLimiter, authController.sendPasswordChangeCode);
router.patch(
  '/change-password',
  authLimiter,
  authenticate,
  validate(changePasswordSchema),
  authController.changePassword,
);

export default router;
