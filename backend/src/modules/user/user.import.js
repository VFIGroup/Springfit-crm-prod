/**
 * Bulk onboarding: creates many accounts at once (e.g. everyone from the old CRM) with the same
 * starting password. Existing emails are skipped, never changed, so it is safe to run twice.
 * Used by scripts/import-users.js; the user list is never stored in the repo.
 */
import { z } from 'zod';
import { AUDIT_ACTIONS } from '#modules/audit/audit-log.model.js';
import { recordAudit } from '#modules/audit/audit.service.js';
import { Role } from '#modules/role/role.model.js';
import { User } from './user.model.js';
import { emailField, nameField, passwordField, titleField } from './user.validation.js';

const MAX_USERS = 1000;

export const importInput = z.object({
  password: passwordField,
  // Default: they must choose their own password at first sign-in.
  mustChangePassword: z.boolean().default(true),
  users: z
    .array(
      z.object({
        name: nameField,
        email: emailField,
        title: titleField.optional(),
        role: z.string().trim().min(1, 'Role slug is required'),
      }),
    )
    .min(1)
    .max(MAX_USERS),
});

/** @returns {{ created: number, skipped: string[], unknownRoles: string[] }} */
export async function importUsers(rawInput) {
  const input = importInput.parse(rawInput);

  const slugs = [...new Set(input.users.map((user) => user.role))];
  const roles = await Role.find({ slug: { $in: slugs } })
    .select('slug')
    .lean();
  const roleBySlug = new Map(roles.map((role) => [role.slug, role._id]));
  const unknownRoles = slugs.filter((slug) => !roleBySlug.has(slug));
  if (unknownRoles.length > 0) return { created: 0, skipped: [], unknownRoles };

  const seen = new Set();
  const skipped = [];
  let created = 0;
  for (const entry of input.users) {
    if (seen.has(entry.email) || (await User.exists({ email: entry.email }))) {
      skipped.push(entry.email);
      continue;
    }
    seen.add(entry.email);
    const user = await User.create({
      name: entry.name,
      email: entry.email,
      title: entry.title || undefined,
      password: input.password,
      mustChangePassword: input.mustChangePassword,
      role: roleBySlug.get(entry.role),
    });
    await recordAudit({
      actor: null,
      action: AUDIT_ACTIONS.USER_CREATE,
      target: { type: 'user', id: user._id },
      changes: {
        name: user.name,
        email: user.email,
        title: user.title ?? null,
        role: entry.role,
        imported: true,
      },
    });
    created += 1;
  }
  return { created, skipped, unknownRoles };
}
