import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import request from 'supertest';
import {
  API,
  PASSWORD,
  getRefreshCookie,
  getRefreshCookieHeader,
  startTestServer,
  uniqueEmail,
  waitFor,
} from './helpers.js';

let server;
let app;

before(async () => {
  server = await startTestServer();
  app = server.app;
});

after(async () => {
  await server?.stop();
});

const getMe = (accessToken) =>
  request(app).get(`${API}/users/me`).set('Authorization', `Bearer ${accessToken}`);
const refresh = (cookie) => request(app).post(`${API}/auth/refresh`).set('Cookie', cookie);

describe('Login', () => {
  it('logs in and returns the user with role, permissions and an httpOnly refresh cookie', async () => {
    const user = await server.createUser({ role: 'sales-exec' });
    const { res, accessToken } = await server.login(user.email);

    assert.equal(res.status, 200);
    const { user: body, permissions } = res.body.data;
    assert.equal(body.email, user.email);
    assert.equal(body.role.slug, 'sales-exec');
    assert.equal(body.role.scope, 'own');
    assert.equal(body.status, 'active');
    assert.equal(body.mustChangePassword, false);
    assert.equal(body.password, undefined);
    assert.equal(body.tokenVersion, undefined);
    assert.ok(permissions.includes('lead.view'));
    assert.ok(!permissions.includes('lead.export'));

    const cookie = getRefreshCookieHeader(res);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Path=\/api\/v1\/auth/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal(res.headers['cache-control'], 'no-store');

    const me = await getMe(accessToken);
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.data.permissions, permissions);
  });

  it('stores a bcrypt hash, never the plain password', async () => {
    const user = await server.createUser();
    const stored = await server.models.User.findById(user._id).select('+password').lean();
    assert.notEqual(stored.password, PASSWORD);
    assert.match(stored.password, /^\$2[aby]\$/);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const user = await server.createUser();
    const wrongPassword = await server.login(user.email, 'WrongPassword1');
    const unknownEmail = await server.login(uniqueEmail());

    assert.equal(wrongPassword.res.status, 401);
    assert.deepEqual(wrongPassword.res.body, unknownEmail.res.body);
  });

  it('blocks NoSQL operator injection', async () => {
    const res = await request(app)
      .post(`${API}/auth/login`)
      .send({ email: { $ne: null }, password: { $ne: null } });
    assert.equal(res.status, 400);
  });

  it('refuses deactivated accounts', async () => {
    const user = await server.createUser({ isActive: false });
    const { res } = await server.login(user.email);
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'ACCOUNT_DISABLED');
  });

  it('has no public signup', async () => {
    const res = await request(app)
      .post(`${API}/auth/signup`)
      .send({ name: 'X', email: uniqueEmail(), password: PASSWORD });
    assert.equal(res.status, 404);
  });
});

describe('Keep me signed in', () => {
  it('without it, the refresh cookie is a browser-session cookie and the server session is short', async () => {
    const user = await server.createUser();
    const { res } = await server.login(user.email, PASSWORD, { remember: false });

    assert.doesNotMatch(getRefreshCookieHeader(res), /Max-Age|Expires/);
    const session = await server.models.Session.findOne({ user: user._id }).lean();
    assert.equal(session.persistent, false);
    assert.ok(session.expiresAt - Date.now() <= 12 * 60 * 60 * 1000 + 1000);
  });

  it('with it, the cookie lasts 7 days, and stays persistent after refreshing', async () => {
    const user = await server.createUser();
    const { res, refreshCookie } = await server.login(user.email, PASSWORD, { remember: true });
    assert.match(getRefreshCookieHeader(res), /Max-Age=604800/);

    const refreshed = await refresh(refreshCookie);
    assert.equal(refreshed.status, 200);
    assert.match(getRefreshCookieHeader(refreshed), /Max-Age=604800/);
  });
});

describe('Temporary passwords', () => {
  it('a user on a temporary password can only change it (or see who they are)', async () => {
    const user = await server.createUser({ mustChangePassword: true });
    const { res, accessToken, refreshCookie } = await server.login(user.email);

    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.mustChangePassword, true);

    const api = server.authedApi(accessToken, refreshCookie);
    assert.equal((await api.get('/users/me')).status, 200);

    const blocked = await api.patch('/users/me', { name: 'Someone' });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'PASSWORD_CHANGE_REQUIRED');

    const changed = await api.patch('/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: 'MyOwnPass99',
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.data.user.mustChangePassword, false);

    const newApi = server.authedApi(changed.body.data.accessToken);
    assert.equal((await newApi.patch('/users/me', { name: 'Someone' })).status, 200);
  });
});

describe('Protected routes', () => {
  it('requires a bearer token', async () => {
    const res = await request(app).get(`${API}/users/me`);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'AUTH_REQUIRED');
  });

  it('rejects a forged token', async () => {
    const res = await getMe('not.a.real-token');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'INVALID_TOKEN');
  });

  it('locks out a user as soon as they are deactivated', async () => {
    const { user, accessToken } = await server.signedIn();
    await server.models.User.updateOne({ _id: user._id }, { isActive: false });
    const res = await getMe(accessToken);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'SESSION_REVOKED');
  });

  it('lets users edit only their own name and phone', async () => {
    const { api, user } = await server.signedIn();
    const res = await api.patch('/users/me', {
      name: 'New Name',
      role: 'admin',
      email: 'hacker@example.com',
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.user.name, 'New Name');
    assert.equal(res.body.data.user.role.slug, 'sales-exec');
    assert.equal(res.body.data.user.email, user.email);
  });

  it('only takes a 10-digit Indian mobile for their own phone, and saves it in one format', async () => {
    const { api } = await server.signedIn();
    for (const phone of ['12345', '98100123', '5810012345', '+1 202 555 0143', '98100123456', 'phone']) {
      const res = await api.patch('/users/me', { phone });
      assert.equal(res.status, 400, `${phone} should be refused`);
    }
    for (const phone of ['9810012345', '+91 98100 12345', '+91-98100-12345', '09810012345', '919810012345']) {
      const res = await api.patch('/users/me', { phone });
      assert.equal(res.status, 200, `${phone} should be accepted`);
      assert.equal(res.body.data.user.phone, '+91 98100 12345');
    }
  });
});

describe('Colour theme', () => {
  it('saves the theme on the account, so it comes back on any device', async () => {
    const { api, refreshCookie } = await server.signedIn();
    const saved = await api.patch('/users/me', { theme: 'midnight' });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.data.user.theme, 'midnight');

    // A new session (another device) gets it with the signed-in user.
    const res = await refresh(refreshCookie);
    assert.equal(res.body.data.user.theme, 'midnight');

    assert.equal((await api.patch('/users/me', { theme: 'neon' })).status, 400);
    assert.equal((await api.patch('/users/me', { theme: 'system' })).status, 200);
  });
});

describe('Refresh tokens and logout', () => {
  it('rotates the refresh token on every use and returns the session again', async () => {
    const { refreshCookie, user } = await server.signedIn();
    const res = await refresh(refreshCookie);

    assert.equal(res.status, 200);
    assert.ok(res.body.data.accessToken);
    assert.equal(res.body.data.user.email, user.email);
    assert.ok(Array.isArray(res.body.data.permissions));
    const newCookie = getRefreshCookie(res);
    assert.ok(newCookie);
    assert.notEqual(newCookie, refreshCookie);
  });

  it('revokes the whole session when an old refresh token is replayed', async () => {
    const { refreshCookie: original } = await server.signedIn();
    const rotated = getRefreshCookie(await refresh(original));

    const replay = await refresh(original);
    assert.equal(replay.status, 401);
    assert.equal(replay.body.code, 'INVALID_REFRESH_TOKEN');

    // The legitimate (newer) token is now dead too: the device must log in again.
    assert.equal((await refresh(rotated)).status, 401);
  });

  it('rejects refresh without a cookie', async () => {
    const res = await request(app).post(`${API}/auth/refresh`);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'REFRESH_TOKEN_MISSING');
  });

  it('logout ends the session', async () => {
    const { refreshCookie } = await server.signedIn();
    const res = await request(app).post(`${API}/auth/logout`).set('Cookie', refreshCookie);
    assert.equal(res.status, 200);
    assert.match(res.headers['set-cookie'][0], /refresh_token=;/);
    assert.equal((await refresh(refreshCookie)).status, 401);
  });

  it('logout-all ends every session and invalidates live access tokens', async () => {
    const laptop = await server.signedIn();
    const phone = await server.login(laptop.user.email);

    const res = await server.authedApi(phone.accessToken).post('/auth/logout-all');
    assert.equal(res.status, 200);

    assert.equal((await getMe(laptop.accessToken)).status, 401);
    assert.equal((await getMe(phone.accessToken)).status, 401);
    assert.equal((await refresh(laptop.refreshCookie)).status, 401);
    assert.equal((await refresh(phone.refreshCookie)).status, 401);
  });
});

describe('Email password reset (for when SMTP is configured)', () => {
  const forgot = (email) => request(app).post(`${API}/auth/forgot-password`).send({ email });
  const reset = (token, password) =>
    request(app).post(`${API}/auth/reset-password`).send({ token, password });
  const resetEmailFor = (email, exclude) =>
    waitFor(() => server.outbox.find((m) => m.type === 'reset' && m.to === email && m !== exclude));

  it('responds identically whether or not the email exists', async () => {
    const user = await server.createUser();
    const unknownEmail = uniqueEmail();

    const known = await forgot(user.email);
    const unknown = await forgot(unknownEmail);

    assert.equal(known.status, 200);
    assert.deepEqual(known.body, unknown.body);

    await resetEmailFor(user.email);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      server.outbox.find((m) => m.to === unknownEmail),
      undefined,
    );
  });

  it('resets the password with a single-use token and signs out everywhere', async () => {
    const { user, accessToken, refreshCookie } = await server.signedIn();
    await forgot(user.email);
    const { token } = await resetEmailFor(user.email);

    assert.equal((await reset(token, 'BrandNewPass1')).status, 200);

    assert.equal((await server.login(user.email)).res.status, 401);
    assert.equal((await getMe(accessToken)).status, 401);
    assert.equal((await refresh(refreshCookie)).status, 401);
    assert.equal((await server.login(user.email, 'BrandNewPass1')).res.status, 200);

    const reuse = await reset(token, 'AnotherPass1');
    assert.equal(reuse.status, 400);
    assert.equal(reuse.body.code, 'INVALID_RESET_TOKEN');

    await waitFor(() => server.outbox.find((m) => m.type === 'password-changed' && m.to === user.email));
  });

  it('only the most recent reset link works', async () => {
    const user = await server.createUser();
    await forgot(user.email);
    const first = await resetEmailFor(user.email);
    await forgot(user.email);
    const second = await resetEmailFor(user.email, first);

    assert.equal((await reset(first.token, 'BrandNewPass1')).status, 400);
    assert.equal((await reset(second.token, 'BrandNewPass1')).status, 200);
  });

  it('enforces password strength on reset', async () => {
    const res = await reset('some-token', 'weak');
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'VALIDATION_ERROR');
  });
});

describe('Forgot password with an emailed code', () => {
  const askCode = (email) => request(app).post(`${API}/auth/forgot-password/code`).send({ email });
  const resetWith = (email, code, password) =>
    request(app).post(`${API}/auth/reset-password/code`).send({ email, code, password });
  const codeFor = async (email) =>
    (await waitFor(() => server.outbox.findLast((m) => m.type === 'reset-code' && m.to === email))).code;
  const wrongCode = (code) => (code === '000000' ? '111111' : '000000');

  it('answers the same whether or not the email has an account, and emails only real ones', async () => {
    const user = await server.createUser();
    const unknownEmail = uniqueEmail();

    const known = await askCode(user.email);
    const unknown = await askCode(unknownEmail);
    assert.equal(known.status, 200);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(known.body.data.expiresInMinutes, 10);

    assert.match(await codeFor(user.email), /^\d{6}$/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      server.outbox.find((m) => m.to === unknownEmail),
      undefined,
    );
  });

  it('resets the password with the code, once, and signs out everywhere', async () => {
    const { user, accessToken, refreshCookie } = await server.signedIn();
    await askCode(user.email);
    const code = await codeFor(user.email);

    assert.equal((await resetWith(user.email, code, 'BrandNewPass1')).status, 200);
    assert.equal((await server.login(user.email)).res.status, 401);
    assert.equal((await getMe(accessToken)).status, 401);
    assert.equal((await refresh(refreshCookie)).status, 401);
    assert.equal((await server.login(user.email, 'BrandNewPass1')).res.status, 200);
    await waitFor(() => server.outbox.find((m) => m.type === 'password-changed' && m.to === user.email));

    const reuse = await resetWith(user.email, code, 'AnotherPass1');
    assert.equal(reuse.status, 400);
    assert.equal(reuse.body.code, 'INVALID_RESET_CODE');

    // The activity log says a code was emailed and the password was reset by code.
    const entries = await server.models.AuditLog.find({ 'target.id': user._id }).lean();
    assert.ok(entries.some((entry) => entry.action === 'auth.password_reset_code_sent'));
    assert.ok(
      entries.some((entry) => entry.action === 'auth.password_reset' && entry.changes?.via === 'code'),
    );
  });

  it('gives a wrong code, someone else’s code and an unknown email the same answer', async () => {
    const person = await server.createUser();
    const other = await server.createUser();
    await askCode(person.email);
    const code = await codeFor(person.email);

    const wrong = await resetWith(person.email, wrongCode(code), 'BrandNewPass1');
    const unknown = await resetWith(uniqueEmail(), code, 'BrandNewPass1');
    const notTheirs = await resetWith(other.email, code, 'BrandNewPass1');
    for (const res of [wrong, unknown, notTheirs]) {
      assert.equal(res.status, 400);
      assert.equal(res.body.code, 'INVALID_RESET_CODE');
    }
    assert.equal((await server.login(person.email)).res.status, 200, 'the password has not changed');
  });

  it('a code dies after five wrong tries', async () => {
    const user = await server.createUser();
    await askCode(user.email);
    const code = await codeFor(user.email);
    for (let i = 0; i < 5; i += 1) await resetWith(user.email, wrongCode(code), 'BrandNewPass1');
    assert.equal((await resetWith(user.email, code, 'BrandNewPass1')).body.code, 'INVALID_RESET_CODE');
  });

  it('checks the new password before using the code, so a weak one does not waste it', async () => {
    const user = await server.createUser();
    await askCode(user.email);
    const code = await codeFor(user.email);

    const weak = await resetWith(user.email, code, 'weak');
    assert.equal(weak.status, 400);
    assert.equal(weak.body.code, 'VALIDATION_ERROR');
    assert.equal((await resetWith(user.email, code, 'BrandNewPass1')).status, 200);
  });

  it('asking again right away does not send a second code; the first still works', async () => {
    const user = await server.createUser();
    await askCode(user.email);
    const code = await codeFor(user.email);
    await askCode(user.email);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(server.outbox.filter((m) => m.type === 'reset-code' && m.to === user.email).length, 1);
    assert.equal((await resetWith(user.email, code, 'BrandNewPass1')).status, 200);
  });

  it('does not email deactivated accounts, and refuses their codes', async () => {
    const user = await server.createUser({ isActive: false });
    await askCode(user.email);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      server.outbox.find((m) => m.to === user.email),
      undefined,
    );
    assert.equal((await resetWith(user.email, '123456', 'BrandNewPass1')).body.code, 'INVALID_RESET_CODE');
  });

  it('a reset also cancels any reset link still waiting', async () => {
    const user = await server.createUser();
    await request(app).post(`${API}/auth/forgot-password`).send({ email: user.email });
    const link = await waitFor(() => server.outbox.find((m) => m.type === 'reset' && m.to === user.email));
    await askCode(user.email);
    const code = await codeFor(user.email);

    assert.equal((await resetWith(user.email, code, 'BrandNewPass1')).status, 200);
    const reuse = await request(app)
      .post(`${API}/auth/reset-password`)
      .send({ token: link.token, password: 'AnotherPass1' });
    assert.equal(reuse.body.code, 'INVALID_RESET_TOKEN');
  });
});

describe('Change password', () => {
  it('requires the correct current password', async () => {
    const { api } = await server.signedIn();
    const res = await api.patch('/auth/change-password', {
      currentPassword: 'WrongPass1',
      newPassword: 'BrandNewPass1',
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_CURRENT_PASSWORD');
  });

  it('changes the password, keeps this device signed in and signs out the others', async () => {
    const { user, api, accessToken } = await server.signedIn();
    const otherDevice = await server.login(user.email);

    const res = await api.patch('/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: 'BrandNewPass1',
    });
    assert.equal(res.status, 200);

    assert.equal((await getMe(res.body.data.accessToken)).status, 200);
    assert.equal((await getMe(accessToken)).status, 401);
    assert.equal((await refresh(otherDevice.refreshCookie)).status, 401);
    assert.equal((await refresh(getRefreshCookie(res))).status, 200);
    assert.equal((await server.login(user.email, 'BrandNewPass1')).res.status, 200);
  });

  it('keeps "Keep me signed in" after changing the password', async () => {
    const { user } = await server.signedIn({ remember: true });
    const session = await server.login(user.email, PASSWORD, { remember: true });
    const api = server.authedApi(session.accessToken, session.refreshCookie);

    const res = await api.patch('/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: 'BrandNewPass1',
    });
    assert.equal(res.status, 200);
    assert.match(getRefreshCookieHeader(res), /Max-Age=604800/);
  });
});

describe('Emailed code for password changes', () => {
  it('when switched on, a change needs the code from the email, which works once', async (t) => {
    const { emailService } = await import('#services/email/email.service.js');
    // Pretend SES is set up for this test only.
    const status = mock.method(emailService, 'status', () => ({
      enabled: true,
      provider: 'AWS SES',
      from: 'x',
    }));
    t.after(() => status.mock.restore());

    const superAdmin = await server.signedIn({ role: 'super-admin' });
    const toggle = await superAdmin.api.patch('/integrations/email/security', { passwordChangeCode: true });
    t.after(() => server.models.AuditLog.db.collection('securitysettings').deleteMany({}));
    assert.equal(toggle.status, 200);
    assert.equal((await request(app).get(`${API}/auth/options`)).body.data.passwordChangeCode, true);

    // A person on a temporary password can still ask for the code.
    const person = await server.signedIn({ mustChangePassword: true });
    const body = { currentPassword: PASSWORD, newPassword: 'CodedPass123' };
    assert.equal((await person.api.patch('/auth/change-password', body)).body.code, 'CODE_REQUIRED');

    const sent = await person.api.post('/auth/change-password/code');
    assert.equal(sent.status, 200);
    assert.match(sent.body.data.sentTo, /•••@/);
    const mail = server.outbox.findLast(
      (item) => item.type === 'change-code' && item.to === person.user.email,
    );
    assert.match(mail.code, /^\d{6}$/);
    assert.equal((await person.api.post('/auth/change-password/code')).body.code, 'CODE_RECENTLY_SENT');

    const wrong = mail.code === '000000' ? '111111' : '000000';
    assert.equal(
      (await person.api.patch('/auth/change-password', { ...body, code: wrong })).body.code,
      'CODE_WRONG',
    );
    const ok = await person.api.patch('/auth/change-password', { ...body, code: mail.code });
    assert.equal(ok.status, 200);
    assert.equal((await server.login(person.user.email, 'CodedPass123')).res.status, 200);
  });

  it('a code dies after five wrong tries, and is off unless switched on', async (t) => {
    const { emailService } = await import('#services/email/email.service.js');
    const status = mock.method(emailService, 'status', () => ({
      enabled: true,
      provider: 'AWS SES',
      from: 'x',
    }));
    t.after(() => status.mock.restore());
    const superAdmin = await server.signedIn({ role: 'super-admin' });
    await superAdmin.api.patch('/integrations/email/security', { passwordChangeCode: true });

    const person = await server.signedIn();
    await person.api.post('/auth/change-password/code');
    const mail = server.outbox.findLast(
      (item) => item.type === 'change-code' && item.to === person.user.email,
    );
    const wrong = mail.code === '000000' ? '111111' : '000000';
    const body = { currentPassword: PASSWORD, newPassword: 'CodedPass123' };
    for (let i = 0; i < 5; i += 1) await person.api.patch('/auth/change-password', { ...body, code: wrong });
    assert.equal(
      (await person.api.patch('/auth/change-password', { ...body, code: mail.code })).body.code,
      'CODE_EXPIRED',
    );

    await superAdmin.api.patch('/integrations/email/security', { passwordChangeCode: false });
    assert.equal((await person.api.post('/auth/change-password/code')).body.code, 'CODE_NOT_NEEDED');
    assert.equal((await person.api.patch('/auth/change-password', body)).status, 200);
  });

  it("can't be switched on while email isn't set up", async () => {
    const superAdmin = await server.signedIn({ role: 'super-admin' });
    const res = await superAdmin.api.patch('/integrations/email/security', { passwordChangeCode: true });
    assert.equal(res.body.code, 'EMAIL_OFF');
  });
});

describe('General', () => {
  it('health check reports the database as up', async () => {
    const res = await request(app).get('/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.database, 'up');
  });

  it('returns JSON 404 for unknown routes', async () => {
    const res = await request(app).get(`${API}/does-not-exist`);
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'ROUTE_NOT_FOUND');
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await request(app)
      .post(`${API}/auth/login`)
      .set('Content-Type', 'application/json')
      .send('{"email": ');
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_JSON');
  });

  it('sets security headers and a request id', async () => {
    const res = await request(app).get('/health');
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.ok(res.headers['x-content-type-options']);
    assert.ok(res.headers['x-request-id']);
  });
});
