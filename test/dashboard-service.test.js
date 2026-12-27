import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadConfig, saveConfig } from '../src/lib/config-manager.js';
import { acquireRenewalLock } from '../src/lib/renewal-lock.js';
import {
  readAuditEvents,
  writeAuditEvent,
} from '../src/lib/audit-logger.js';
import {
  addDashboardAccount,
  getDashboard,
  getDashboardAudit,
  reloginDashboardAccount,
  removeDashboardAccount,
  runDashboardRenewal,
  updateDashboardAccount,
  updateDashboardDefaultTripProfile,
  updateDashboardTripProfile,
} from '../src/web/dashboard-service.js';

function apiResponse(data) {
  return {
    ok: true,
    json: async () => ({ code: 200, data }),
  };
}

test('dashboard aggregates account, vehicle configuration, and renewal history', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-web-dashboard-'));
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;
  const originalFetch = globalThis.fetch;
  process.env.AMAP_JS_KEY = 'test-map-key';
  process.env.AMAP_JS_SECURITY_CODE = 'test-security-code';

  try {
    saveConfig({
      users: [{
        auth: 'test-token',
        bjt_phone: '13800000001',
        entry_type: '六环外',
        preferred_vehicle: '京A12345',
        auto_renew: true,
      }],
    });
    globalThis.fetch = async (url) => {
      if (url.endsWith('/pro/vehicleController/getUserIdInfo')) {
        return apiResponse([{
          vId: 'vehicle-1',
          hphm: '京A12345',
          hpzl: '02',
          cllx: '01',
          fdjh: 'ABC123',
          ppxh: 'TEST',
          zcsj: '2024-01-02',
        }]);
      }
      if (url.endsWith('/pro/applyRecordController/stateList')) {
        return apiResponse({
          bzclxx: [{
            vId: 'vehicle-1',
            hphm: '京A12345',
            sycs: 8,
            syts: 20,
            bnbzyy: '审核未通过，该车辆在京有未处理的交通违法行为。',
            bzxx: [{
              applyId: 'apply-1',
              blzt: 4,
              blztmc: '失败(审核不通过)',
              shsbyy: '10023',
              shsbyyms: '审核未通过，该车辆在京有未处理的交通违法行为。',
              yxqs: '2026-08-01',
              yxqz: '2026-08-07',
              sqsj: '2026-07-31 08:00:00',
            }],
          }],
        });
      }
      return apiResponse({});
    };
    writeAuditEvent('renewal_submitted', {
      account: '13800000001',
      plate: '京A12345',
      result: 'success',
      source: 'cron',
    });

    const dashboard = await getDashboard({
      securityContext: { localRequest: false, secureRequest: true },
    });
    const audit = getDashboardAudit({ since: '30d' });

    assert.equal(dashboard.summary.accountCount, 1);
    assert.equal(dashboard.summary.vehicleCount, 1);
    assert.deepEqual(dashboard.mapConfig, {
      enabled: true,
      key: 'test-map-key',
      securityCode: 'test-security-code',
    });
    assert.equal(dashboard.scheduler.counts.eligible, 1);
    assert.equal(
      dashboard.runtime.businessApiLastSuccessAt,
      dashboard.generatedAt,
    );
    assert.ok(dashboard.runtime.timeZone);
    assert.equal(dashboard.security.connection, 'https');
    assert.equal(
      dashboard.security.checks.find((check) => check.id === 'public_https')
        .status,
       'pass',
    );
    assert.equal(dashboard.accounts[0].name, '13800000001');
    assert.equal(dashboard.accounts[0].phone, '13800000001');
    assert.equal(dashboard.accounts[0].vehicles[0].engineNumber, '••••23');
    assert.equal(dashboard.accounts[0].vehicles[0].preferred, true);
    assert.equal(dashboard.accounts[0].vehicles[0].records[0].applyId, 'apply-1');
    assert.equal(
      dashboard.accounts[0].vehicles[0].records[0].failureReasonCode,
      '10023',
    );
    assert.equal(
      dashboard.accounts[0].vehicles[0].records[0].failureReason,
      '审核未通过，该车辆在京有未处理的交通违法行为。',
    );
    assert.equal(
      dashboard.accounts[0].vehicles[0].cannotApplyReason,
      '审核未通过，该车辆在京有未处理的交通违法行为。',
    );
    assert.equal(
      dashboard.accounts[0].vehicles[0].lastExecution.event,
      'renewal_submitted',
    );
    assert.equal(audit.items[0].account, '13800000001');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.AMAP_JS_KEY;
    delete process.env.AMAP_JS_SECURITY_CODE;
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('dashboard updates only supported account renewal settings', () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-web-config-'));
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;

  try {
    saveConfig({
      users: [{
        name: '配置账号',
        auth: 'test-token',
        bjt_phone: '13800000001',
        entry_type: '六环外',
        auto_renew: true,
      }],
    });

    updateDashboardAccount('1', {
      autoRenew: false,
      entryType: '六环内',
      preferredVehicle: '京B12345',
    }, { actor: 'test-admin-b' });

    const user = loadConfig().users[0];
    assert.equal(user.auto_renew, false);
    assert.equal(user.entry_type, '六环内');
    assert.equal(user.preferred_vehicle, '京B12345');
    assert.throws(
      () => updateDashboardAccount(
        '1',
        { entryType: '不限区域' },
        { actor: 'test-admin-b' },
      ),
      /只能是六环内或六环外/,
    );
    const audit = readAuditEvents({ since: '1d', limit: 10 });
    assert.equal(audit.length, 2);
    assert.equal(audit[0].source, 'web');
    assert.equal(audit[0].actor, 'test-admin-b');
    assert.equal(audit[0].result, 'success');
    assert.equal(audit[1].source, 'web');
    assert.equal(audit[1].actor, 'test-admin-b');
    assert.equal(audit[1].result, 'failure');
    assert.equal(audit[1].error, '进京证类型只能是六环内或六环外');
  } finally {
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('dashboard saves and validates account trip profiles', () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-web-trip-'));
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;

  try {
    saveConfig({
      users: [{
        name: '出行账号',
        auth: 'test-token',
        bjt_phone: '13800000001',
        auto_renew: false,
      }],
    });

    const input = {
      inBeijingAddress: '北京市朝阳区测试路 1 号',
      inBeijingLongitude: '116.40',
      inBeijingLatitude: '39.90',
      destinationAddress: '北京市海淀区测试路 2 号',
      destinationLongitude: '116.30',
      destinationLatitude: '39.95',
      destinationArea: '海淀区',
      districtCode: '008',
      purposeName: '其它',
      purposeCode: '06',
    };
    const result = updateDashboardTripProfile('1', input, {
      actor: 'test-admin-b',
    });

    assert.equal(result.updated, true);
    assert.equal(
      loadConfig().users[0].trip_profile.destination.address,
      input.destinationAddress,
    );
    assert.equal(
      loadConfig().users[0].trip_profile.current_location.longitude,
      input.inBeijingLongitude,
    );
    assert.equal(loadConfig().users[0].trip_profile_mode, 'custom');
    assert.throws(
      () => updateDashboardTripProfile(
        '1',
        { ...input, destinationLatitude: '200' },
        { actor: 'test-admin-b' },
      ),
      /目的地纬度无效/,
    );
    assert.doesNotThrow(() => updateDashboardAccount(
      '1',
      { autoRenew: true },
      { actor: 'test-admin-b' },
    ));

    const systemDefaultResult = updateDashboardDefaultTripProfile(input, {
      actor: 'test-admin-b',
    });
    assert.equal(systemDefaultResult.updated, true);
    assert.equal(
      loadConfig().default_trip_profile.destination.address,
      input.destinationAddress,
    );

    const defaultResult = updateDashboardTripProfile(
      '1',
      { tripProfileMode: 'default' },
      { actor: 'test-admin-b' },
    );
    assert.equal(defaultResult.tripProfileMode, 'default');
    assert.equal(defaultResult.tripProfile.destination.area, '海淀区');
    assert.equal(loadConfig().users[0].trip_profile_mode, 'default');
    assert.equal(loadConfig().users[0].trip_profile, null);
    assert.doesNotThrow(() => updateDashboardAccount(
      '1',
      { autoRenew: true },
      { actor: 'test-admin-b' },
    ));
  } finally {
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('dashboard securely adds, edits, reauthenticates, and removes accounts', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-web-accounts-'));
  const originalFetch = globalThis.fetch;
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;

  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/pro/vehicleController/getUserIdInfo')) {
        return apiResponse([]);
      }
      if (String(url).endsWith('/pro/relationController/add')) {
        return apiResponse({});
      }
      throw new Error(`unexpected request: ${url}`);
    };
    const created = await addDashboardAccount(
      {
        name: '新账号',
        phone: '13800000001',
        password: 'initial-secret',
        emailRecipient: 'notify@example.com',
        tripProfileMode: 'default',
        licenseNumber: '京A12345',
        licensePlateType: '02',
        engineNumber: 'ABC123',
        brand: 'TEST',
        registrationDate: '2024-01-02',
        vehicleType: '01',
      },
      {
        actor: 'test-admin-a',
        loginFn: async (phone, password) => {
          assert.equal(phone, '13800000001');
          assert.equal(password, 'initial-secret');
          return 'first-token';
        },
      },
    );
    assert.equal(created.id, '1');
    const savedUser = loadConfig().users[0];
    assert.equal(savedUser.name, '新账号');
    assert.equal(savedUser.auth, 'first-token');
    assert.equal(savedUser.bjt_phone, '13800000001');
    assert.equal(savedUser.bjt_pwd, 'initial-secret');
    assert.equal(savedUser.email_recipient, 'notify@example.com');
    assert.equal(savedUser.preferred_vehicle, '京A12345');
    assert.equal(savedUser.email_test.status, 'failure');
    assert.match(savedUser.email_test.error, /尚未配置 SMTP/);

    updateDashboardAccount(
      '1',
      {
        name: '家庭账号',
        entryType: '六环内',
        autoRenew: false,
      },
      { actor: 'test-admin-a' },
    );
    assert.equal(loadConfig().users[0].name, '家庭账号');
    assert.equal(loadConfig().users[0].entry_type, '六环内');
    assert.equal(loadConfig().users[0].auto_renew, false);
    await assert.rejects(
      reloginDashboardAccount(
        '1',
        { password: 'wrong-secret' },
        {
          actor: 'test-admin-a',
          loginFn: async () => { throw new Error('密码错误'); },
        },
      ),
      /北京通登录失败：密码错误/,
    );
    assert.equal(loadConfig().users[0].auth, 'first-token');
    assert.equal(loadConfig().users[0].bjt_pwd, 'initial-secret');

    await reloginDashboardAccount(
      '1',
      { password: 'next-secret' },
      { actor: 'test-admin-a', loginFn: async () => 'second-token' },
    );
    assert.equal(loadConfig().users[0].auth, 'second-token');
    assert.equal(loadConfig().users[0].bjt_pwd, 'next-secret');
    assert.doesNotMatch(
      readFileSync(join(configDir, 'config.json'), 'utf8'),
      /initial-secret|next-secret|first-token|second-token/,
    );

    assert.throws(
      () => removeDashboardAccount('2', { actor: 'test-admin-a' }),
      /账号不存在/,
    );
    assert.deepEqual(
      removeDashboardAccount('1', { actor: 'test-admin-a' }),
      { removed: true },
    );
    assert.equal(loadConfig()?.users?.length ?? 0, 0);

    const auditText = JSON.stringify(readAuditEvents({ since: '1d', limit: 50 }));
    assert.doesNotMatch(auditText, /initial-secret|wrong-secret|next-secret|first-token|second-token/);
    assert.match(auditText, /test-admin-a/);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('dashboard uses an existing Beijing Traffic Management vehicle when adding an account', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-web-existing-vehicle-'));
  const originalFetch = globalThis.fetch;
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;

  try {
    let addVehicleCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/pro/vehicleController/getUserIdInfo')) {
        return apiResponse([{
          vId: 'vehicle-1',
          hphm: '京A12345',
          hpzl: '02',
          cllx: '01',
        }]);
      }
      if (String(url).endsWith('/pro/relationController/add')) {
        addVehicleCalls += 1;
        return apiResponse({});
      }
      throw new Error(`unexpected request: ${url}`);
    };

    await addDashboardAccount(
      {
        emailRecipient: 'notify@example.com',
        password: 'initial-secret',
        phone: '13800000002',
        tripProfileMode: 'default',
      },
      { loginFn: async () => 'test-token' },
    );

    assert.equal(addVehicleCalls, 0);
    assert.equal(loadConfig().users[0].preferred_vehicle, '京A12345');
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('dashboard rejects a concurrent renewal for the same account', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-web-lock-'));
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;
  const user = {
    name: '互斥账号',
    auth: 'test-token',
    bjt_phone: '13800000008',
  };
  try {
    saveConfig({ users: [user] });
    const release = acquireRenewalLock(user);
    try {
      await assert.rejects(
        runDashboardRenewal('1', { licenseNumber: '京A12345' }),
        (error) => error?.statusCode === 409 && /正在执行/.test(error.message),
      );
    } finally {
      release();
    }
  } finally {
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('dashboard validates account choices and falls back to the phone as its name', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-web-add-validation-'));
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;
  const validCredentials = {
    emailRecipient: 'notify@example.com',
    phone: '13800000001',
    password: 'initial-secret',
    licenseNumber: '京A12345',
    licensePlateType: '02',
    engineNumber: 'ABC123',
    brand: 'TEST',
    registrationDate: '2024-01-02',
    vehicleType: '01',
  };
  const loginFn = async () => 'test-token';
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/pro/vehicleController/getUserIdInfo')) {
        return apiResponse([]);
      }
      if (String(url).endsWith('/pro/relationController/add')) {
        return apiResponse({});
      }
      throw new Error(`unexpected request: ${url}`);
    };
    await assert.rejects(
      addDashboardAccount(
        validCredentials,
        { loginFn },
      ),
      /请选择使用系统默认或自定义出行配置/,
    );
    await assert.rejects(
      addDashboardAccount(
        {
          ...validCredentials,
          tripProfileMode: 'custom',
        },
        { loginFn },
      ),
      /在京地址不能为空/,
    );
    assert.equal(loadConfig()?.users?.length ?? 0, 0);

    const created = await addDashboardAccount(
      {
        ...validCredentials,
        tripProfileMode: 'default',
      },
      { loginFn },
    );
    assert.equal(created.name, validCredentials.phone);
    assert.equal(loadConfig().users[0].name, validCredentials.phone);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});
