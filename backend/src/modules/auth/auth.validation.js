import { z } from 'zod';
import { emailField, passwordField } from '#modules/user/user.validation.js';
import { requiredString } from '#utils/validation.js';

// Login and "current password" only check presence: strength rules apply when a password is set,
// and old accounts may have passwords created under older rules.
const existingPassword = (label) =>
  requiredString(label).min(1, `${label} is required`).max(128, `${label} is too long`);

const tokenField = requiredString('Token').trim().min(1, 'Token is required').max(256, 'Token is invalid');

export const loginSchema = {
  body: z.object({
    email: emailField,
    password: existingPassword('Password'),
    remember: z.boolean({ error: 'remember must be true or false' }).default(false),
  }),
};

export const forgotPasswordSchema = {
  body: z.object({ email: emailField }),
};

export const resetPasswordSchema = {
  body: z.object({ token: tokenField, password: passwordField }),
};

export const changePasswordSchema = {
  body: z
    .object({
      currentPassword: existingPassword('Current password'),
      newPassword: passwordField,
      // The emailed code, when password changes need one (Admin → Integrations → Email).
      code: z
        .string()
        .trim()
        .regex(/^\d{6}$/, 'Enter the 6-digit code')
        .optional(),
    })
    .refine((body) => body.currentPassword !== body.newPassword, {
      message: 'New password must be different from the current password',
      path: ['newPassword'],
    }),
};
