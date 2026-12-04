/**
 * Creates a Super Admin with a generated temporary password and prints the credentials.
 * Run once on a fresh database; that person then onboards everyone else from the app.
 *
 *   npm run create-super-admin -- --name "Asha Verma" --email asha@company.com
 */
import { z } from 'zod';
import { SUPER_ADMIN_SLUG } from '#modules/role/role.defaults.js';
import { Role } from '#modules/role/role.model.js';
import { ensureDefaultRoles } from '#modules/role/role.service.js';
import { User } from '#modules/user/user.model.js';
import { emailField, nameField } from '#modules/user/user.validation.js';
import { generateTemporaryPassword } from '#utils/password.js';
import { fail, printCredentials, readArgs, withDatabase } from './cli.js';

const args = readArgs(
  z.object({ name: nameField, email: emailField }),
  'npm run create-super-admin -- --name "Full Name" --email you@company.com',
);

if (args) {
  await withDatabase(async () => {
    await ensureDefaultRoles();

    if (await User.exists({ email: args.email })) {
      fail(
        `A user with email ${args.email} already exists. To set a new password: npm run reset-password -- --email ${args.email}`,
      );
      return;
    }

    const role = await Role.findOne({ slug: SUPER_ADMIN_SLUG });
    const password = generateTemporaryPassword();
    await User.create({ ...args, password, mustChangePassword: true, role: role._id });

    printCredentials({ heading: 'Super Admin created', ...args, password });
  }).catch((error) => fail(error.message));
}
