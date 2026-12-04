/**
 * Emergency password reset for any account (e.g. the only Super Admin is locked out).
 * Sets a generated temporary password, signs the user out everywhere and prints the new password.
 *
 *   npm run reset-password -- --email asha@company.com
 */
import { z } from 'zod';
import { revokeAllSessions } from '#modules/auth/session.service.js';
import { User } from '#modules/user/user.model.js';
import { emailField } from '#modules/user/user.validation.js';
import { generateTemporaryPassword } from '#utils/password.js';
import { fail, printCredentials, readArgs, withDatabase } from './cli.js';

const args = readArgs(z.object({ email: emailField }), 'npm run reset-password -- --email you@company.com');

if (args) {
  await withDatabase(async () => {
    const user = await User.findOne({ email: args.email });
    if (!user) {
      fail(`No user with email ${args.email}.`);
      return;
    }

    const password = generateTemporaryPassword();
    user.password = password;
    user.mustChangePassword = true;
    user.isActive = true;
    user.tokenVersion += 1;
    await user.save();
    await revokeAllSessions(user._id);

    printCredentials({ heading: 'Password reset', name: user.name, email: user.email, password });
  }).catch((error) => fail(error.message));
}
