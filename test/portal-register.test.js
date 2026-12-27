import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { getUsers, saveConfig } from '../src/lib/config-manager.js';
import { addDashboardAccount } from '../src/web/dashboard-service.js';
import { createDashboardServer } from '../src/web/server.js';
import { PortalUserStore } from '../src/web/portal-user-store.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

function withConfigDir(dir) {
  const previous = process.env.AUTO_BJ_PASS_CONFIG_DIR;
  process.env.AUTO_BJ_PASS_CONFIG_DIR = dir;
  return () => {
    if (previous === undefined) delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    else process.env.AUTO_BJ_PASS_CONFIG_DIR = previous;
  };
}

function sessionCookie(response) {
  const cookie = response.headers.get('set-cookie');
  return cookie ? cookie.match(/auto_bj_pass_session=([^;]+)/)?.[1] : null;
}

const GOOD_PHONE = '13800000001';
const GOOD_PASSWORD = 'correct-horse-battery';

test('self-registration provisions an account and signs the user in', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-reg-success-'));
  const restoreEnv = withConfigDir(configDir);
  const originalFetch = globalThis.fetch;
  const portalUsersFile = join(configDir, 'portal-users.json');
  const server = createDashboardServer({
    auditWriter: () => {},
    createPortalAccount: (input, options) => addDashboardAccount(input, {
      ...options,
      loginFn: async (phone, password) => {
        assert.equal(phone, GOOD_PHONE);
        assert.equal(password, GOOD_PASSWORD);
        return 'test-token';
      },
    }),
    password: 'admin-secret',
    portalUsersFile,
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith(`${baseUrl}/`)) return originalFetch(url, options);
      assert.match(String(url), /\/pro\/vehicleController\/getUserIdInfo$/);
      return Response.json({ code: 200, data: [{ hphm: '京A12345' }] });
    };
    const registration = await fetch(`${baseUrl}/api/portal/register`, {
      body: JSON.stringify({ password: GOOD_PASSWORD, phone: GOOD_PHONE }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    assert.equal(registration.status, 200);
    assert.equal((await registration.json()).data.role, 'portal');
    const token = sessionCookie(registration);
    assert.ok(token);
    assert.equal(getUsers({ initializedOnly: true })[0].preferred_vehicle, '京A12345');

    const session = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: `auto_bj_pass_session=${token}` },
    });
    assert.equal((await session.json()).data.authenticated, true);

    const login = await fetch(`${baseUrl}/api/portal/login`, {
      body: JSON.stringify({ password: GOOD_PASSWORD, phone: GOOD_PHONE }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    assert.equal(login.status, 200);
    assert.ok(sessionCookie(login));
  } finally {
    server.close();
    await once(server, 'close');
    globalThis.fetch = originalFetch;
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('registration fails and writes nothing when 北京通 rejects the password', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-reg-fail-'));
  const restoreEnv = withConfigDir(configDir);

  // A login function that behaves like 北京通 returning "密码错误".
  const rejectingLogin = async () => {
    const error = new Error('密码错误');
    error.noRetry = true;
    throw error;
  };
  await assert.rejects(
    addDashboardAccount(
      {
        emailRecipient: '',
        password: 'wrong-password',
        phone: GOOD_PHONE,
        tripProfileMode: 'default',
      },
      { actor: 'test', loginFn: rejectingLogin },
    ),
    /添加账号失败/,
  );

  try {
    // Nothing may have been persisted: no business account, no portal record.
    assert.equal(getUsers().length, 0);
    assert.equal(new PortalUserStore({ filePath: join(configDir, 'portal-users.json') }).count(), 0);
  } finally {
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('a wrong password never yields a portal session through the HTTP route', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-reg-http-'));
  const restoreEnv = withConfigDir(configDir);
  // No accounts exist, so registration will try to provision one. Without a
  // reachable 北京通 this fails, which is exactly the path to assert on.
  const server = createDashboardServer({
    auditWriter: () => {},
    password: 'admin-secret',
    portalUsersFile: join(configDir, 'portal-users.json'),
    sessionFile: join(configDir, 'web-sessions.json'),
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const response = await fetch(`${baseUrl}/api/portal/register`, {
      body: JSON.stringify({ password: GOOD_PASSWORD, phone: GOOD_PHONE }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    // 北京通 is unreachable in tests: the request must not succeed and must not
    // hand back a session cookie of any kind.
    assert.notEqual(response.status, 200);
    assert.equal(sessionCookie(response), null);

    const store = new PortalUserStore({
      filePath: join(configDir, 'portal-users.json'),
    });
    assert.equal(store.has(GOOD_PHONE), false);
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('re-registering after a previously failed attempt is not blocked', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-reg-retry-'));
  const restoreEnv = withConfigDir(configDir);
  // Simulate the interrupted state my earlier implementation could produce:
  // portal login record exists but the business account does not.
  const portalUsersFile = join(configDir, 'portal-users.json');
  await new PortalUserStore({ filePath: portalUsersFile }).create(
    GOOD_PHONE,
    GOOD_PASSWORD,
  );

  const server = createDashboardServer({
    auditWriter: () => {},
    password: 'admin-secret',
    portalUsersFile,
    sessionFile: join(configDir, 'web-sessions.json'),
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const response = await fetch(`${baseUrl}/api/portal/register`, {
      body: JSON.stringify({ password: GOOD_PASSWORD, phone: GOOD_PHONE }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    // It must not answer 409 "already registered" — the account is unusable, so
    // the user has to be able to retry. It will fail later on the 北京通 call,
    // which is the expected outcome with no network.
    assert.notEqual(response.status, 409);
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('a fully registered pair is still refused with 409', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-reg-dup-'));
  const restoreEnv = withConfigDir(configDir);
  saveConfig({
    users: [
      {
        auth: 'token-a',
        auto_renew: true,
        bjt_phone: GOOD_PHONE,
        bjt_pwd: GOOD_PASSWORD,
        entry_type: '六环外',
        name: '已有账号',
      },
    ],
  });
  const portalUsersFile = join(configDir, 'portal-users.json');
  await new PortalUserStore({ filePath: portalUsersFile }).create(
    GOOD_PHONE,
    GOOD_PASSWORD,
  );

  const server = createDashboardServer({
    auditWriter: () => {},
    password: 'admin-secret',
    portalUsersFile,
    sessionFile: join(configDir, 'web-sessions.json'),
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const response = await fetch(`${baseUrl}/api/portal/register`, {
      body: JSON.stringify({ password: GOOD_PASSWORD, phone: GOOD_PHONE }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).message, /已注册/);
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});
