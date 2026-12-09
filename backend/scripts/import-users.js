/**
 * Creates many accounts at once from JSON on stdin (the list is never saved in the repo):
 *
 *   { "password": "...", "mustChangePassword": true,
 *     "users": [{ "name": "Asha Verma", "email": "asha@company.com", "title": "ASM - Pune", "role": "sales-exec" }] }
 *
 *   npm run import-users < users.json
 *
 * Emails that already have an account are skipped. Prints counts only.
 */
import { ensureDefaultRoles } from '#modules/role/role.service.js';
import { importUsers } from '#modules/user/user.import.js';
import { fail, withDatabase } from './cli.js';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

let input;
try {
  input = JSON.parse(await readStdin());
} catch {
  fail('Pipe the users JSON on stdin: npm run import-users < users.json');
}

if (input) {
  await withDatabase(async () => {
    await ensureDefaultRoles();
    const result = await importUsers(input);
    if (result.unknownRoles.length > 0) {
      fail(`Unknown role slug(s): ${result.unknownRoles.join(', ')}. Nothing was imported.`);
      return;
    }
    console.log(
      `\n✔ Created ${result.created} account(s). Skipped ${result.skipped.length} that already existed.`,
    );
    if (result.skipped.length > 0) console.log(`  Skipped: ${result.skipped.join(', ')}`);
  }).catch((error) => fail(error.issues ? JSON.stringify(error.issues.slice(0, 5), null, 2) : error.message));
}
