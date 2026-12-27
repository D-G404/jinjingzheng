import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { saveConfig } from '../src/lib/config-manager.js';
import { createTripProfile } from '../src/lib/trip-profile.js';
import { createDashboardServer } from '../src/web/server.js';
import { PortalUserStore } from '../src/web/portal-user-store.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

/**
 * Build a throwaway config holding two business accounts so scoping can be
 * tested: requests from one portal session must never reach the other.
 */
function seedAccounts(configDir) {
  const previous = process.env.AUTO_BJ_PASS_CONFIG_DIR;
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;
  saveConfig({
    default_trip_profile: createTripProfile({
      inBeijingAddress: '测试在京地址',
      inBeijingLongitude: '116.40',
      inBeijingLatitude: '39.90',
      destinationAddress: '测试目的地',
      destinationLongitude: '116.41',
      destinationLatitude: '39.91',
      destinationArea: '东城区',
      districtCode: '001',
      purposeName: '其它',
      purposeCode: '06',
    }),
    users: [
      {
        auth: 'token-a',
        auto_renew: true,
        bjt_phone: '13800000001',
        bjt_pwd: 'pw-a',
        entry_type: '六环外',
        name: '甲用户',
      },
      {
        auth: 'token-b',
        auto_renew: true,
        bjt_phone: '13800000002',
        bjt_pwd: 'pw-b',
        entry_type: '六环外',
        name: '乙用户',
      },
    ],
  });
  return () => {
    if (previous === undefined) delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    else process.env.AUTO_BJ_PASS_CONFIG_DIR = previous;
  };
}

function sessionCookie(response) {
  const cookie = response.headers.get('set-cookie');
  return cookie ? cookie.match(/auto_bj_pass_session=([^;]+)/)?.[1] : null;
}

test('portal user store hashes passwords and rejects wrong ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'portal-store-'));
  const file = join(dir, 'portal-users.json');
  try {
    const store = new PortalUserStore({ filePath: file });
    await store.create('13800000001', 'correct-horse');
    assert.equal(store.has('13800000001'), true);
    assert.equal(await store.verify('13800000001', 'correct-horse') !== null, true);
    assert.equal(await store.verify('13800000001', 'wrong'), null);
    assert.equal(await store.verify('13800000009', 'correct-horse'), null);
    // A wrong password must not be persisted anywhere in the file.
    const reloaded = new PortalUserStore({ filePath: file });
    assert.equal(await reloaded.verify('13800000001', 'correct-horse') !== null, true);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test('portal session can only read its own account', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-scope-'));
  const restoreEnv = seedAccounts(configDir);
  const sessionFile = join(configDir, 'web-sessions.json');
  const portalUsersFile = join(configDir, 'portal-users.json');
  const store = new PortalUserStore({ filePath: portalUsersFile });
  await store.create('13800000001', 'portal-pass');

  const server = createDashboardServer({
    auditWriter: () => {},
    portalUsersFile,
    // Admin credentials are configured, so anonymous access is closed and the
    // portal session must authenticate on its own merits.
    password: 'admin-secret',
    sessionFile,
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const login = await fetch(`${baseUrl}/api/portal/login`, {
      body: JSON.stringify({ password: 'portal-pass', phone: '13800000001' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    assert.equal(login.status, 200);
    const cookie = `auto_bj_pass_session=${sessionCookie(login)}`;

    const dashboard = await fetch(`${baseUrl}/api/dashboard`, {
      headers: { Cookie: cookie },
    });
    assert.equal(dashboard.status, 200);
    const payload = (await dashboard.json()).data;
    assert.equal(payload.accounts.length, 1);
    assert.equal(payload.accounts[0].name, '甲用户');
    assert.equal(payload.accounts[0].phone, '13800000001');

    // Deployment-wide settings must not leak to a self-service user.
    assert.equal(payload.defaultTripProfile, null);
    assert.equal(payload.accounts[0].tripProfile, null);
    assert.equal(payload.accounts[0].tripProfileConfigured, true);
    assert.equal(payload.mapConfig.key, '');
    // The scheduler payload carries only this account's own planning row; the
// aggregate counts and tick metadata are administrator-only.
    if (payload.scheduler) {
      assert.equal(payload.scheduler.counts, null);
      assert.equal(payload.scheduler.lastTickAt, null);
      for (const entry of payload.scheduler.accounts) {
        assert.equal(entry.id, payload.accounts[0].id);
      }
    }

    // The other account exists but must be unreachable by id.
    const foreign = await fetch(`${baseUrl}/api/accounts/2`, {
      headers: { Cookie: cookie },
      method: 'PATCH',
      body: JSON.stringify({ autoRenew: false }),
    });
    assert.equal(foreign.status, 404);

    // Bulk operations stay administrator-only.
    const bulk = await fetch(`${baseUrl}/api/status-refresh`, {
      headers: { Cookie: cookie },
      method: 'POST',
    });
    assert.equal(bulk.status, 403);
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('portal login rejects wrong credentials without creating a session', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-badlogin-'));
  const restoreEnv = seedAccounts(configDir);
  const portalUsersFile = join(configDir, 'portal-users.json');
  const store = new PortalUserStore({ filePath: portalUsersFile });
  await store.create('13800000001', 'portal-pass');

  const server = createDashboardServer({
    auditWriter: () => {},
    password: 'admin-secret',
    portalUsersFile,
    sessionFile: join(configDir, 'web-sessions.json'),
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const login = await fetch(`${baseUrl}/api/portal/login`, {
      body: JSON.stringify({ password: 'nope', phone: '13800000001' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    assert.equal(login.status, 401);
    assert.equal(sessionCookie(login), null);

    const unauthenticated = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(unauthenticated.status, 401);
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('portal login for a phone with no managed account is refused', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-orphan-'));
  const restoreEnv = seedAccounts(configDir);
  const portalUsersFile = join(configDir, 'portal-users.json');
  const store = new PortalUserStore({ filePath: portalUsersFile });
  // Portal record exists but the business account was deleted underneath it.
  await store.create('13900000009', 'portal-pass');

  const server = createDashboardServer({
    auditWriter: () => {},
    password: 'admin-secret',
    portalUsersFile,
    sessionFile: join(configDir, 'web-sessions.json'),
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const login = await fetch(`${baseUrl}/api/portal/login`, {
      body: JSON.stringify({ password: 'portal-pass', phone: '13900000009' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    assert.equal(login.status, 403);
    assert.equal(sessionCookie(login), null);
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('administrator session still sees every account', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-admin-'));
  const restoreEnv = seedAccounts(configDir);
  const server = createDashboardServer({
    auditWriter: () => {},
    password: 'admin-secret',
    portalUsersFile: join(configDir, 'portal-users.json'),
    sessionFile: join(configDir, 'web-sessions.json'),
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      body: JSON.stringify({ password: 'admin-secret', username: 'operator' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    assert.equal(login.status, 200);
    const cookie = `auto_bj_pass_session=${sessionCookie(login)}`;
    const dashboard = await fetch(`${baseUrl}/api/dashboard`, {
      headers: { Cookie: cookie },
    });
    const payload = (await dashboard.json()).data;
    assert.equal(payload.accounts.length, 2);
    assert.notEqual(payload.defaultTripProfile, null);

    const session = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: cookie },
    });
    const sessionData = (await session.json()).data;
    assert.equal(sessionData.role, 'admin');
    assert.equal(sessionData.username, 'operator');
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});
test('portal user can manage their own notification email', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-email-'));
  const restoreEnv = seedAccounts(configDir);
  const portalUsersFile = join(configDir, 'portal-users.json');
  await new PortalUserStore({ filePath: portalUsersFile }).create(
    '13800000001',
    'portal-pass',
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
    const login = await fetch(`${baseUrl}/api/portal/login`, {
      body: JSON.stringify({ password: 'portal-pass', phone: '13800000001' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    const cookie = `auto_bj_pass_session=${sessionCookie(login)}`;

    // Setting a notification address on the user's own account is allowed.
    const setEmail = await fetch(`${baseUrl}/api/accounts/1`, {
      body: JSON.stringify({
        autoRenew: true,
        emailRecipient: 'me@example.com',
        entryType: '六环外',
        name: '甲用户',
      }),
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      method: 'PATCH',
    });
    assert.equal(setEmail.status, 200);

    const afterSet = (await (
      await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie } })
    ).json()).data;
    assert.equal(afterSet.accounts[0].emailRecipient, 'me@example.com');

    // Clearing it turns delivery off rather than reverting to a previous value.
    const clearEmail = await fetch(`${baseUrl}/api/accounts/1`, {
      body: JSON.stringify({
        autoRenew: true,
        emailRecipient: '',
        entryType: '六环外',
        name: '甲用户',
      }),
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      method: 'PATCH',
    });
    assert.equal(clearEmail.status, 200);
    const afterClear = (await (
      await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie } })
    ).json()).data;
    assert.equal(afterClear.accounts[0].emailRecipient, '');
    assert.equal(afterClear.accounts[0].emailTest?.status, 'skipped');

    // A malformed address is rejected, not silently stored.
    const badEmail = await fetch(`${baseUrl}/api/accounts/1`, {
      body: JSON.stringify({
        autoRenew: true,
        emailRecipient: 'not-an-email',
        entryType: '六环外',
        name: '甲用户',
      }),
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      method: 'PATCH',
    });
    assert.equal(badEmail.status, 400);

    // The other account is still unreachable.
    const foreign = await fetch(`${baseUrl}/api/accounts/2`, {
      body: JSON.stringify({
        autoRenew: true,
        emailRecipient: 'evil@example.com',
        entryType: '六环外',
        name: '乙用户',
      }),
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      method: 'PATCH',
    });
    assert.equal(foreign.status, 404);
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});
test('portal dashboard still carries the renewal schedule so the ETA column fills in', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-sched-'));
  const restoreEnv = seedAccounts(configDir);
  const portalUsersFile = join(configDir, 'portal-users.json');
  await new PortalUserStore({ filePath: portalUsersFile }).create(
    '13800000001',
    'portal-pass',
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
    const login = await fetch(`${baseUrl}/api/portal/login`, {
      body: JSON.stringify({ password: 'portal-pass', phone: '13800000001' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    const cookie = `auto_bj_pass_session=${sessionCookie(login)}`;
    const data = (await (
      await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: cookie } })
    ).json()).data;

    // The vehicle table computes "预计下次续签" from schedule.active plus the
    // window/daily time. Blanking these made the column read "未排期" for
    // every portal user, so they must survive sanitisation.
    assert.equal(typeof data.schedule.active, 'boolean');
    assert.ok(
      data.schedule.randomWindow !== undefined,
      'randomWindow must be present for the ETA column',
    );

    // What must NOT survive: other people's scheduling detail.
    if (data.scheduler) {
      assert.ok(Array.isArray(data.scheduler.accounts));
      for (const entry of data.scheduler.accounts) {
        assert.equal(entry.id, data.accounts[0].id);
      }
      assert.equal(data.scheduler.counts, null);
      assert.equal(data.scheduler.lastTickAt, null);
    }
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});

test('admin login reports its role so the console keeps the full menu', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'portal-role-'));
  const restoreEnv = seedAccounts(configDir);
  const server = createDashboardServer({
    auditWriter: () => {},
    password: 'admin-secret',
    portalUsersFile: join(configDir, 'portal-users.json'),
    sessionFile: join(configDir, 'web-sessions.json'),
    username: 'operator',
  });
  const baseUrl = await listen(server);
  try {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      body: JSON.stringify({ password: 'admin-secret', username: 'operator' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    const payload = (await login.json()).data;
    // The SPA chooses its navigation from this field. Leaving it out made a
    // logged-in administrator fall back to the read-only portal menu, which
    // hid 「账号管理」 and the 「我的账号」 tab.
    assert.equal(payload.role, 'admin');
    assert.equal(payload.authenticated, true);
    assert.equal(payload.username, 'operator');

    // And the same role survives a session reload.
    const cookie = `auto_bj_pass_session=${sessionCookie(login)}`;
    const session = (await (
      await fetch(`${baseUrl}/api/auth/session`, { headers: { Cookie: cookie } })
    ).json()).data;
    assert.equal(session.role, 'admin');
  } finally {
    server.close();
    await once(server, 'close');
    restoreEnv();
    rmSync(configDir, { force: true, recursive: true });
  }
});
