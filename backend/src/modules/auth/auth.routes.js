import { Router } from 'express';
import { authenticate } from '#middlewares/authenticate.js';
import {
  authLimiter,
  codeLimiter,
  emailLimiter,
  loginCodeEmailLimiter,
  loginCodeIpLimiter,
  loginIpLimiter,
  loginLimiter,
  resetCodeEmailLimiter,
  resetCodeIpLimiter,
} from '#middlewares/rate-limiter.js';
import { validate } from '#middlewares/validate.js';
import * as authController from './auth.controller.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginCodeRequestSchema,
  loginCodeSchema,
  loginSchema,
  resetCodeRequestSchema,
  resetPasswordSchema,
  resetWithCodeSchema,
} from './auth.validation.js';

const router = Router();

// Auth responses contain tokens: browsers and proxies must never cache them.
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// Public. There is no signup: admins create accounts (POST /users).
router.post('/login', loginIpLimiter, loginLimiter, validate(loginSchema), authController.login);
// Sign in with a 6-digit code sent by email instead of the password.
router.post(
  '/login/code',
  loginCodeIpLimiter,
  validate(loginCodeRequestSchema),
  loginCodeEmailLimiter,
  authController.requestLoginCode,
);
router.post(
  '/login/code/verify',
  loginIpLimiter,
  loginLimiter,
  validate(loginCodeSchema),
  authController.loginWithCode,
);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
// Whether the "forgot password" email works, so the page can offer it or say to ask an admin.
router.get('/options', authController.options);
// Email-based reset: works once SMTP is configured.
router.post('/forgot-password', emailLimiter, validate(forgotPasswordSchema), authController.forgotPassword);
router.post('/reset-password', authLimiter, validate(resetPasswordSchema), authController.resetPassword);
// The login screen's "Forgot password": a 6-digit code by email, then the code with the new password.
router.post(
  '/forgot-password/code',
  resetCodeIpLimiter,
  validate(resetCodeRequestSchema),
  resetCodeEmailLimiter,
  authController.requestPasswordResetCode,
);
router.post(
  '/reset-password/code',
  authLimiter,
  validate(resetWithCodeSchema),
  authController.resetPasswordWithCode,
);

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
