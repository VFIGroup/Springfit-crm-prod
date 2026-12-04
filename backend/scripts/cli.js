/** Small helpers shared by the command-line scripts. */
import { parseArgs } from 'node:util';
import { connectDatabase, disconnectDatabase } from '#config/database.js';

export function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exitCode = 1;
}

/** Parses --flags and validates them with a Zod object schema. Returns null (and prints why) on error. */
export function readArgs(schema, usage) {
  const options = Object.fromEntries(Object.keys(schema.shape).map((key) => [key, { type: 'string' }]));
  const { values } = parseArgs({ options });
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `  --${issue.path.join('.')}: ${issue.message}`);
    fail(`Invalid arguments:\n${problems.join('\n')}\n\nUsage: ${usage}`);
    return null;
  }
  return parsed.data;
}

/** Connects to MongoDB, runs `task`, always disconnects. */
export async function withDatabase(task) {
  await connectDatabase();
  try {
    await task();
  } finally {
    await disconnectDatabase();
  }
}

export function printCredentials({ heading, name, email, password }) {
  console.log(`\n✔ ${heading}`);
  console.log(`\n  Name:      ${name}`);
  console.log(`  Email:     ${email}`);
  console.log(`  Password:  ${password}   (temporary: they must choose a new one at first sign-in)\n`);
}
