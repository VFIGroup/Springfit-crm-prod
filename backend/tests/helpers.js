import { mock } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';

export const API = '/api/v1';
export const PASSWORD = 'Password123';

let emailCounter = 0;
export const uniqueEmail = () => `user${Date.now()}${emailCounter++}@example.com`;

/** Extracts "refresh_token=..." from a response, ready to send back in a Cookie header. */
export function getRefreshCookie(res) {
  const cookies = res.headers['set-cookie'] ?? [];
  return cookies.find((cookie) => cookie.startsWith('refresh_token='))?.split(';')[0];
}

/** The full Set-Cookie line for the refresh token (to inspect its attributes). */
export function getRefreshCookieHeader(res) {
  return (res.headers['set-cookie'] ?? []).find((cookie) => cookie.startsWith('refresh_token='));
}

/** Poll until `findFn` returns something truthy (for work the API does in the background). */
export async function waitFor(findFn, { timeoutMs = 3000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = findFn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('waitFor: condition not met in time');
}

/**
 * Starts an in-memory MongoDB and the Express app wired to it, with default roles seeded.
 * Emails are captured in `outbox` instead of being sent.
 *
 * @param {object} [options.env]  extra environment variables (e.g. Meta settings)
 */
export async function startTestServer({ env = {} } = {}) {
  const mongod = await MongoMemoryServer.create();

  // Must be set before any app module is imported (config is validated on import).
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: mongod.getUri(),
    JWT_ACCESS_SECRET: 'test-only-secret-that-is-long-enough-1234567890',
    BCRYPT_SALT_ROUNDS: '4', // fast hashing for tests only
    LEAD_DATA_KEY: Buffer.alloc(32, 7).toString('base64'), // test-only key
    PHONE_REVEAL_DAILY_LIMIT: '3',
    LEAD_EXPORT_MAX_ROWS: '5',
    ...env,
  });

  const { connectDatabase, disconnectDatabase } = await import('#config/database.js');
  const { createApp } = await import('../src/app.js');
  const { emailService } = await import('#services/email/email.service.js');
  const { ensureDefaultRoles } = await import('#modules/role/role.service.js');
  const { User } = await import('#modules/user/user.model.js');
  const { Role } = await import('#modules/role/role.model.js');
  const { Region } = await import('#modules/org/region.model.js');
  const { Team } = await import('#modules/org/team.model.js');
  const { AuditLog } = await import('#modules/audit/audit-log.model.js');
  const { Session } = await import('#modules/auth/session.model.js');

  const outbox = [];
  mock.method(emailService, 'sendPasswordReset', async (user, token) => {
    outbox.push({ type: 'reset', to: user.email, token });
  });
  mock.method(emailService, 'sendPasswordChanged', async (user) => {
    outbox.push({ type: 'password-changed', to: user.email });
  });
  mock.method(emailService, 'sendWelcome', async (user, token, { invitedBy }) => {
    outbox.push({ type: 'welcome', to: user.email, token, invitedBy });
    return true;
  });
  mock.method(emailService, 'sendNotice', async (user, notice) => {
    outbox.push({ type: 'notice', to: user.email, ...notice });
    return true;
  });
  mock.method(emailService, 'sendCustomerEmail', async (recipient, message) => {
    outbox.push({ type: 'customer-email', to: recipient.email, ...message });
    return true;
  });
  mock.method(emailService, 'sendVisitSchedule', async (user, schedule) => {
    outbox.push({ type: 'visit-schedule', to: user.email, ...schedule });
    return true;
  });
  mock.method(emailService, 'sendFollowUpReminder', async (user, reminder) => {
    outbox.push({ type: 'follow-ups', to: user.email, ...reminder });
    return true;
  });
  mock.method(emailService, 'sendWelcomeGuide', async (user, guide) => {
    outbox.push({ type: 'welcome-guide', to: user.email, name: user.name, ...guide });
    return true;
  });
  mock.method(emailService, 'sendAnnouncement', async (user, message) => {
    outbox.push({ type: 'announcement', to: user.email, name: user.name, ...message });
    return true;
  });
  mock.method(emailService, 'sendLoginCode', async (user, code) => {
    outbox.push({ type: 'login-code', to: user.email, code });
    return true;
  });
  mock.method(emailService, 'sendPasswordChangeCode', async (user, code) => {
    outbox.push({ type: 'change-code', to: user.email, code });
    return true;
  });
  mock.method(emailService, 'sendPasswordResetCode', async (user, code) => {
    outbox.push({ type: 'reset-code', to: user.email, code });
    return true;
  });
  mock.method(emailService, 'sendPasswordResetByAdmin', async (user, { adminName }) => {
    outbox.push({ type: 'reset-by-admin', to: user.email, adminName });
    return true;
  });

  await connectDatabase(mongod.getUri());
  await ensureDefaultRoles();
  // Tests only: "cce", the Sales Exec role as it was before 2026-12-21 (adds leads, works tickets
  // and customers). The real Sales Exec role no longer has those.
  {
    await Role.updateOne(
      { slug: 'cce' },
      {
        $setOnInsert: {
          slug: 'cce',
          name: 'Customer Care (test)',
          description: 'Test role',
          scope: 'own',
          permissions: [
            'lead.view',
            'lead.create',
            'lead.update',
            'lead.transfer',
            'lead.phone.reveal',
            'customer.view',
            'service.work',
          ],
        },
      },
      { upsert: true },
    );
  }
  await Promise.all([User.init(), Region.init(), Team.init()]); // unique indexes ready

  const app = createApp();

  /** Insert a user directly. By default they have already chosen their own password. */
  async function createUser({
    role = 'sales-exec',
    team = null,
    region = null,
    name = 'Test User',
    email = uniqueEmail(),
    password = PASSWORD,
    mustChangePassword = false,
    isActive = true,
  } = {}) {
    const roleDoc = await Role.findOne({ slug: role });
    if (!roleDoc) throw new Error(`Unknown role slug: ${role}`);
    return User.create({
      name,
      email,
      role: roleDoc._id,
      team: team?._id ?? null,
      region: team?.region ?? region?._id ?? null,
      password,
      mustChangePassword,
      isActive,
    });
  }

  async function login(email, password = PASSWORD, { remember } = {}) {
    const res = await request(app).post(`${API}/auth/login`).send({ email, password, remember });
    return { res, accessToken: res.body.data?.accessToken, refreshCookie: getRefreshCookie(res) };
  }

  /** Create a user and log in. Returns { user, accessToken, refreshCookie, api }. */
  async function signedIn(options = {}) {
    const user = await createUser(options);
    const session = await login(user.email, options.password ?? PASSWORD, options);
    if (!session.accessToken) throw new Error(`Login failed: ${JSON.stringify(session.res.body)}`);
    return { user, ...session, api: authedApi(session.accessToken, session.refreshCookie) };
  }

  /** supertest calls with the Authorization header (and refresh cookie, if given) already set. */
  function authedApi(accessToken, refreshCookie) {
    const call = (method, path, body) => {
      let req = request(app)[method](`${API}${path}`).set('Authorization', `Bearer ${accessToken}`);
      if (refreshCookie) req = req.set('Cookie', refreshCookie);
      return body === undefined ? req : req.send(body);
    };
    return {
      get: (path) => call('get', path),
      post: (path, body) => call('post', path, body),
      patch: (path, body) => call('patch', path, body),
      put: (path, body) => call('put', path, body),
      delete: (path, body) => call('delete', path, body),
    };
  }

  async function createTeam(name, region) {
    return Team.create({ name, region: region._id });
  }

  async function createRegion(name) {
    return Region.create({ name });
  }

  return {
    app,
    outbox,
    models: { User, Role, Region, Team, AuditLog, Session },
    createUser,
    login,
    signedIn,
    authedApi,
    createRegion,
    createTeam,
    async stop() {
      mock.restoreAll();
      await disconnectDatabase();
      await mongod.stop();
    },
  };
}
