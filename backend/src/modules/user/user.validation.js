import { z } from 'zod';
import { atLeastOneField, idParams, objectId, paginationQuery, requiredString } from '#utils/validation.js';
import { THEME_IDS } from '#constants/themes.js';
import { USER_STATUSES } from './user.model.js';

// ---- Reusable field rules (also used by the auth module and the CLI) ----

export const nameField = requiredString('Name')
  .trim()
  .min(2, 'Name must be at least 2 characters')
  .max(100, 'Name must be at most 100 characters');

export const emailField = requiredString('Email')
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email('Please provide a valid email address'));

export const phoneField = requiredString('Phone')
  .trim()
  .regex(/^\+?[0-9\s-]{7,20}$/, 'Please provide a valid phone number');

// An Indian mobile: 10 digits starting 6-9, with or without +91 / 91 / 0 in front.
const INDIAN_MOBILE = /^(?:\+?91|0)?([6-9]\d{9})$/;

/** A person's own mobile number (Account → Profile), saved as "+91 98100 12345". */
export const mobileField = requiredString('Phone')
  .trim()
  .transform((value) => value.replace(/[\s()-]/g, ''))
  .refine(
    (value) => INDIAN_MOBILE.test(value),
    'Enter a valid 10-digit mobile number starting with 6, 7, 8 or 9',
  )
  .transform((value) => {
    const digits = value.match(INDIAN_MOBILE)[1];
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  });

export const passwordField = requiredString('Password')
  .min(8, 'Password must be at least 8 characters')
  .regex(/[A-Za-z]/, 'Password must contain at least one letter')
  .regex(/\d/, 'Password must contain at least one number')
  // bcrypt silently ignores everything after 72 bytes, so reject longer passwords.
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password is too long');

export const titleField = z
  .string({ error: 'Job title must be text' })
  .trim()
  .max(100, 'Job title must be at most 100 characters');

/** Teams someone is in besides their main one. */
const otherTeamsField = z.array(objectId('Team')).max(10, 'Choose at most 10 other teams');

// ---- Request schemas ----

export const userIdSchema = { params: idParams('User id') };

export const updateMeSchema = {
  body: atLeastOneField(
    z.object({
      name: nameField.optional(),
      phone: mobileField.optional(),
      theme: z.enum(THEME_IDS, { error: 'Unknown theme' }).optional(),
    }),
  ),
};

export const createUserSchema = {
  body: z.object({
    name: nameField,
    email: emailField,
    phone: phoneField.optional(),
    title: titleField.optional(),
    // Temporary password the admin hands to the user; they must change it at first sign-in.
    password: passwordField,
    roleId: objectId('Role'),
    teamId: objectId('Team').optional(),
    regionId: objectId('Region').optional(),
    otherTeamIds: otherTeamsField.optional(),
    // Email them a "set your password" link (when email is set up). On unless turned off.
    sendWelcome: z.boolean().optional(),
  }),
};

export const updateUserSchema = {
  params: idParams('User id'),
  body: atLeastOneField(
    z.object({
      name: nameField.optional(),
      email: emailField.optional(),
      // An empty string removes the phone number.
      phone: phoneField.or(z.literal('')).optional(),
      // An empty string removes the job title.
      title: titleField.optional(),
      roleId: objectId('Role').optional(),
      // null removes the user from their team / region
      teamId: objectId('Team').nullable().optional(),
      regionId: objectId('Region').nullable().optional(),
      // Teams they are also in (the whole list; [] = only their main team).
      otherTeamIds: otherTeamsField.optional(),
      isActive: z.boolean({ error: 'isActive must be true or false' }).optional(),
    }),
  ),
};

export const resetUserPasswordSchema = {
  params: idParams('User id'),
  body: z.object({
    // The admin's own current password: confirms it's really them before resetting someone else.
    adminPassword: requiredString('Your password')
      .min(1, 'Enter your password to confirm')
      .max(128, 'Your password is too long'),
    // The new temporary password for the user.
    password: passwordField,
  }),
};

export const listUsersSchema = {
  query: z.object({
    ...paginationQuery,
    roleId: objectId('Role').optional(),
    teamId: objectId('Team').optional(),
    regionId: objectId('Region').optional(),
    status: z.enum(Object.values(USER_STATUSES)).optional(),
    search: z.string().trim().max(100).optional(),
  }),
};
