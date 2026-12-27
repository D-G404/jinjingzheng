import {
  getCronRuntimeInfo,
  getCronScheduleInfo,
} from '../commands/cron.js';
import { applyPermit } from '../commands/run.js';
import { createAuthenticatedApi } from '../lib/authenticated-api.js';
import { login } from '../lib/bjt-login.js';
import {
  getAccountLabel,
  getSystemDefaultTripProfile,
  getUsers,
  removeUser,
  resolveUser,
  setSystemDefaultTripProfile,
  updateUser,
  upsertUser,
} from '../lib/config-manager.js';
import {
  maskPlate,
  maskPhone,
  queryAuditEvents,
  readAuditEvents,
  writeAuditEvent,
} from '../lib/audit-logger.js';
import {
  parseStateData,
  parseVehicle,
  vehicleToApiDict,
} from '../lib/models.js';
import {
  createTripProfile,
  getTripProfileMode,
  isUserTripProfileConfigured,
  resolveUserTripProfile,
} from '../lib/trip-profile.js';
import { RenewalLockError, withRenewalLock } from '../lib/renewal-lock.js';
import { getSmtpConfig, sendSmtpEmail } from '../lib/email-notifier.js';
import { loadConfig } from '../lib/config-manager.js';
import { refreshAllStatuses, getCachedAccountStatus } from '../lib/status-cache.js';

const ENTRY_TYPES = new Set(['六环内', '六环外']);
const PLATE_TYPES = new Set(['01', '02', '06', '13', '51', '52']);
const VEHICLE_TYPES = new Set(['01', '02']);
const PHONE_PATTERN = /^1\d{10}$/;
const MAX_ACCOUNT_NAME_LENGTH = 40;
const MAX_PASSWORD_LENGTH = 256;

function getSecurityStatus({ localRequest = true, secureRequest = false } = {}) {
  const protectedTransport = localRequest || secureRequest;
  return {
    checks: [
      {
        detail: protectedTransport
          ? secureRequest
            ? '当前请求已通过 HTTPS 加密传输'
            : '当前请求来自本机回环地址'
          : '当前公网请求未检测到 HTTPS',
        id: 'password_transport',
        label: '北京通密码安全传输',
        status: protectedTransport ? 'pass' : 'warning',
      },
      {
        detail: 'Dashboard 响应不会包含北京通业务 token',
        id: 'token_exposure',
        label: '业务 token 不返回浏览器',
        status: 'pass',
      },
      {
        detail: '应用日志遮盖手机号和车牌；审计日志保留业务账号和车牌，不记录凭据',
        id: 'log_redaction',
        label: '日志敏感信息保护',
        status: 'pass',
      },
      {
        detail: localRequest
          ? '当前为本机访问；公网部署仍必须使用 HTTPS'
          : secureRequest
            ? '当前公网访问已检测到 HTTPS'
            : '请检查反向代理证书与 X-Forwarded-Proto 配置',
        id: 'public_https',
        label: '公网访问 HTTPS',
        status: localRequest ? 'info' : secureRequest ? 'pass' : 'warning',
      },
    ],
    connection: secureRequest ? 'https' : localRequest ? 'local' : 'http',
  };
}

function getErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function writeWebFailure(
  event,
  error,
  { actor = null, user = null, ...fields } = {},
) {
  writeAuditEvent(
    event,
    {
      ...fields,
      account: user ? getAccountLabel(user) : null,
      actor,
      error: getErrorMessage(error),
      result: 'failure',
      source: 'web',
    },
    { level: 'error' },
  );
}

/**
 * Resolve a managed business account by its dashboard id.
 *
 * `scopePhone` is the 北京通 phone bound to the calling portal session. When it
 * is set (i.e. the request came from a self-service user rather than an
 * administrator) any account belonging to a different phone is rejected with
 * 404 — deliberately not 403, so a scoped user cannot probe which account ids
 * exist on this deployment.
 */
function getAccountById(accountId, scopePhone = null) {
  if (accountId === undefined || accountId === null || accountId === '') {
    throw new WebServiceError('必须指定账号', 400);
  }
  const users = getUsers({ initializedOnly: true });
  let user;
  try {
    user = resolveUser(users, accountId);
  } catch {
    throw new WebServiceError('账号不存在或尚未完成初始化', 404);
  }
  if (!user) {
    throw new WebServiceError('账号不存在或尚未完成初始化', 404);
  }
  if (scopePhone && user.bjt_phone !== scopePhone) {
    throw new WebServiceError('账号不存在或尚未完成初始化', 404);
  }
  return { user, users };
}

function createApi(user) {
  return createAuthenticatedApi(user);
}

function getDashboardAccountName(user, index) {
  return user?.name?.trim() || String(user?.bjt_phone || '') || `账号${index + 1}`;
}

function validateAccountName(value, fallback = '') {
  const name = String(value || '').trim() || fallback;
  if (!name) throw new WebServiceError('账号名称不能为空', 400);
  if (name.length > MAX_ACCOUNT_NAME_LENGTH) {
    throw new WebServiceError(`账号名称不能超过 ${MAX_ACCOUNT_NAME_LENGTH} 个字符`, 400);
  }
  return name;
}

function validatePhone(value) {
  const phone = String(value || '').trim();
  if (!PHONE_PATTERN.test(phone)) {
    throw new WebServiceError('请输入有效的 11 位北京通手机号', 400);
  }
  return phone;
}

function validatePassword(value) {
  const password = String(value || '');
  if (!password) throw new WebServiceError('北京通密码不能为空', 400);
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new WebServiceError('北京通密码长度不正确', 400);
  }
  return password;
}

/**
 * Email notification is optional. An empty value disables it for the account;
 * a non-empty value must be a plausible address.
 */
function validateEmailRecipient(value) {
  const address = String(value || '').trim();
  if (!address) return '';
  if (!/^\S+@\S+\.\S+$/.test(address)) {
    throw new WebServiceError('请输入有效的收件邮箱地址', 400);
  }
  return address;
}


function validateEntryType(value, fallback = '六环外') {
  const entryType = value || fallback;
  if (!ENTRY_TYPES.has(entryType)) {
    throw new WebServiceError('进京证类型只能是六环内或六环外', 400);
  }
  return entryType;
}

function maskEngine(value) {
  const text = String(value || '');
  if (text.length <= 2) return text;
  return `${'•'.repeat(Math.max(2, text.length - 2))}${text.slice(-2)}`;
}

function normalizeRecords(stateVehicle) {
  const records = [
    ...(stateVehicle?.records || []),
    ...(stateVehicle?.secondaryRecords || []),
  ];
  const unique = new Map();
  for (const record of records) {
    const key = record.applyId || [
      record.applyTime,
      record.validFrom,
      record.validTo,
      record.statusCode,
    ].join('|');
    unique.set(key, record);
  }
  return [...unique.values()].sort((left, right) =>
    String(right.applyTime || right.validFrom).localeCompare(
      String(left.applyTime || left.validFrom),
    ),
  );
}

function mergeVehicle(fullVehicle, stateVehicle, user, account) {
  return {
    accountId: account.id,
    accountName: account.name,
    vehicleId: fullVehicle?.vehicleId || stateVehicle?.vId || '',
    licenseNumber:
      fullVehicle?.licenseNumber || stateVehicle?.licenseNumber || '',
    licensePlateType:
      fullVehicle?.licensePlateType || stateVehicle?.licensePlateType || '',
    licensePlateTypeName: fullVehicle?.licensePlateTypeName || '',
    vehicleType: fullVehicle?.vehicleType || stateVehicle?.vehicleType || '',
    vehicleTypeName: fullVehicle?.vehicleTypeName || '',
    engineNumber: maskEngine(fullVehicle?.engineNumber),
    brand: fullVehicle?.brand || '',
    registrationDate: fullVehicle?.registrationDate || '',
    preferred:
      user.preferred_vehicle ===
      (fullVehicle?.licenseNumber || stateVehicle?.licenseNumber),
    usedTimes: stateVehicle?.usedTimes ?? 0,
    totalDays: stateVehicle?.totalDays ?? 0,
    availableDays: stateVehicle?.availableDays ?? 0,
    remainingTimes: stateVehicle?.remainingTimes ?? '',
    remainingDays: stateVehicle?.remainingDays ?? '',
    cannotApplyReason: stateVehicle?.cannotApplyReason || '',
    records: normalizeRecords(stateVehicle),
  };
}

async function loadAccountDashboard(user, index, defaultTripProfile) {
  const api = createApi(user);
  const account = {
    id: String(index + 1),
    name: getDashboardAccountName(user, index),
    phone: String(user.bjt_phone || ''),
    entryType: user.entry_type || '六环外',
    autoRenew: user.auto_renew !== false,
    preferredVehicle: user.preferred_vehicle || '',
    tripProfile: resolveUserTripProfile(user, defaultTripProfile),
    tripProfileMode: getTripProfileMode(user),
    tripProfileConfigured: isUserTripProfileConfigured(
      user,
      defaultTripProfile,
    ),
    emailRecipient: user.email_recipient || '',
    emailTest: user.email_test || null,
  };

  try {
    const [rawVehicles, homePage] = await Promise.all([
      api.listVehicles(),
      api.loadHomePageData(),
    ]);
    const fullVehicles = rawVehicles.map(parseVehicle);
    const stateVehicles = parseStateData(homePage.state).vehicles;
    const plates = new Set([
      ...fullVehicles.map((vehicle) => vehicle.licenseNumber),
      ...stateVehicles.map((vehicle) => vehicle.licenseNumber),
    ]);
    const vehicles = [...plates].map((plate) =>
      mergeVehicle(
        fullVehicles.find((vehicle) => vehicle.licenseNumber === plate),
        stateVehicles.find((vehicle) => vehicle.licenseNumber === plate),
        user,
        account,
      ),
    );
    return { ...account, vehicles, error: null, lastRefreshedAt: new Date().toISOString() };
  } catch (error) {
    const cached = getCachedAccountStatus(user, index);
    if (cached?.state) {
      const stateVehicles = cached.state.vehicles || [];
      const vehicles = stateVehicles.map((vehicle) =>
        mergeVehicle(null, vehicle, user, account));
      return {
        ...account,
        vehicles,
        error: error instanceof Error ? error.message : '读取账号失败',
        lastRefreshedAt: cached.refreshedAt || null,
      };
    }
    return {
      ...account,
      vehicles: [],
      error: error instanceof Error ? error.message : '读取账号失败',
      lastRefreshedAt: null,
    };
  }
}

export async function getDashboard({ securityContext = {}, scopePhone = null } = {}) {
  const allUsers = getUsers({ initializedOnly: true });
  // A scoped session (self-service portal user) may only ever see the single
  // account bound to its own phone. Indexes must stay those of the full user
  // list so account ids remain stable regardless of who is looking.
  const visibleUsers = scopePhone
    ? allUsers.filter((user) => user.bjt_phone === scopePhone)
    : allUsers;
  const defaultTripProfile = getSystemDefaultTripProfile();
  const accounts = await Promise.all(
    visibleUsers.map((user) =>
      loadAccountDashboard(user, allUsers.indexOf(user), defaultTripProfile)),
  );
  const auditEvents = scopePhone
    ? readAuditEvents({ since: '30d', limit: 500 })
        .filter((event) =>
          [scopePhone, maskPhone(scopePhone)].includes(event.account))
        .reverse()
    : readAuditEvents({ since: '30d', limit: 500 }).reverse();
  for (const account of accounts) {
    const auditAccountNames = new Set(
      [account.name, account.phone, maskPhone(account.name), maskPhone(account.phone)]
        .filter(Boolean),
    );
    for (const vehicle of account.vehicles) {
      const maskedPlate = maskPlate(vehicle.licenseNumber);
      const lastExecution = auditEvents.find(
        (event) =>
          auditAccountNames.has(event.account) &&
          [vehicle.licenseNumber, maskedPlate].includes(event.plate) &&
          String(event.event || '').startsWith('renewal_'),
      );
      vehicle.lastExecution = lastExecution
        ? {
            event: lastExecution.event,
            result: lastExecution.result || lastExecution.level,
            timestamp: lastExecution.timestamp,
          }
        : null;
    }
  }
  let schedule;
  try {
    schedule = getCronScheduleInfo();
  } catch {
    schedule = { active: false, description: null, randomWindow: null };
  }
  const scheduler = getCronRuntimeInfo(schedule, visibleUsers);
  const generatedAt = new Date().toISOString();
  return {
    generatedAt,
    defaultTripProfile,
    mapConfig: {
      enabled: Boolean(
        process.env.AMAP_JS_KEY && process.env.AMAP_JS_SECURITY_CODE,
      ),
      key: process.env.AMAP_JS_KEY || '',
      securityCode: process.env.AMAP_JS_SECURITY_CODE || '',
    },
    schedule,
    scheduler,
    security: getSecurityStatus(securityContext),
    runtime: {
      businessApiLastSuccessAt: accounts.some((account) => !account.error)
        ? generatedAt
        : null,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
    accounts,
    summary: {
      accountCount: accounts.length,
      vehicleCount: accounts.reduce(
        (total, account) => total + account.vehicles.length,
        0,
      ),
      failedAccountCount: accounts.filter((account) => account.error).length,
    },
  };
}

export async function addDashboardAccount(
  input,
  { actor = null, loginFn = login } = {},
) {
  let phone = '';
  try {
    phone = validatePhone(input?.phone);
    const password = validatePassword(input?.password);
    const emailRecipient = validateEmailRecipient(input?.emailRecipient);
    const name = validateAccountName(input?.name, phone);
    const entryType = validateEntryType(input?.entryType || '六环外');
    const tripProfileMode = input?.tripProfileMode;
    if (!['default', 'custom'].includes(tripProfileMode)) {
      throw new WebServiceError('请选择使用系统默认或自定义出行配置', 400);
    }
    let tripProfile = null;
    if (tripProfileMode === 'custom') {
      try {
        tripProfile = createTripProfile(input);
      } catch (error) {
        throw new WebServiceError(getErrorMessage(error), 400);
      }
    }
    if (getUsers().some((user) => user.bjt_phone === phone)) {
      throw new WebServiceError('该北京通手机号已存在，请使用重新登录', 409);
    }
    if (getUsers().some((user) => user.name?.trim() === name)) {
      throw new WebServiceError('账号名称已存在，请使用其他名称', 409);
    }

    const token = await loginFn(phone, password);
    const user = {
      name,
      auth: token,
      bjt_phone: phone,
      bjt_pwd: password,
      entry_type: entryType,
      notify_urls: [],
      email_recipient: emailRecipient,
      preferred_vehicle: '',
      auto_renew: true,
      trip_profile_mode: tripProfileMode,
      trip_profile: tripProfile,
    };
    const api = createApi(user);
    const existingVehicles = (await api.listVehicles()).map(parseVehicle);
    if (existingVehicles.length > 0) {
      user.preferred_vehicle = existingVehicles[0].licenseNumber;
    } else {
      const vehicle = validateVehicleInput(input);
      await api.addVehicle(vehicleToApiDict(vehicle));
      user.preferred_vehicle = vehicle.licenseNumber;
      writeAuditEvent('vehicle_added', {
        account: name,
        actor,
        result: 'success',
        plate: vehicle.licenseNumber,
        plate_type: vehicle.licensePlateType,
        vehicle_type: vehicle.vehicleType,
        source: 'web',
      });
    }
    const index = upsertUser(user);
    writeAuditEvent('account_initialized', {
      account: name,
      actor,
      phone,
      result: 'success',
      entry_type: entryType,
      auto_renew: true,
      profile_source: tripProfileMode,
      source: 'web',
    });
    // Email is optional: skip the automatic test send when the user did not
    // provide a recipient, otherwise every emailless account would be stored
    // with a spurious failure record.
    let emailTest = null;
    if (!emailRecipient) {
      emailTest = { status: 'skipped', tested_at: null, error: null };
    } else {
      try {
        emailTest = await testDashboardAccountEmail(String(index + 1), { actor });
      } catch (error) {
        emailTest = {
          status: 'failure',
          error: getErrorMessage(error),
          tested_at: new Date().toISOString(),
        };
      }
    }
    return { id: String(index + 1), name, phone, emailTest };
  } catch (error) {
    writeWebFailure('account_initialized', error, { actor, phone });
    if (error instanceof WebServiceError) throw error;
    throw new WebServiceError(`添加账号失败：${getErrorMessage(error)}`, 400);
  }
}

export async function testDashboardAccountEmail(
  accountId,
  { actor = null, scopePhone = null } = {},
) {
  let user = null;
  try {
    ({ user } = getAccountById(accountId, scopePhone));
    if (!user.email_recipient) {
      throw new WebServiceError('该账号尚未设置收件邮箱', 400);
    }
    const smtp = getSmtpConfig(loadConfig());
    if (!smtp) throw new WebServiceError('尚未配置 SMTP 发信信息', 400);
    const vehicles = (await createApi(user).listVehicles()).map(parseVehicle);
    const plate = vehicles.find((vehicle) => vehicle.licenseNumber === user.preferred_vehicle)
      ?.licenseNumber || vehicles[0]?.licenseNumber || '该账号车辆';
    await sendSmtpEmail(
      smtp,
      user.email_recipient,
      `${plate}进京证收发提醒`,
      `${plate} 进京证通知测试，如果在垃圾邮箱请移出并添加发件人到通讯录`,
    );
    const emailTest = { status: 'success', tested_at: new Date().toISOString(), error: null };
    updateUser({ email_test: emailTest }, user.bjt_phone);
    writeAuditEvent('email_tested', {
      account: getAccountLabel(user),
      actor,
      result: 'success',
      source: 'web',
    });
    return emailTest;
  } catch (error) {
    const message = getErrorMessage(error);
    if (user) {
      updateUser({
        email_test: { status: 'failure', tested_at: new Date().toISOString(), error: message },
      }, user.bjt_phone);
    }
    writeWebFailure('email_tested', error, { actor, user });
    throw error instanceof WebServiceError
      ? error
      : new WebServiceError(`测试邮件发送失败：${message}`, 502);
  }
}

export async function refreshDashboardAccountStatus(
  accountId,
  { actor = null, scopePhone = null } = {},
) {
  const { user, users } = getAccountById(accountId, scopePhone);
  const index = users.indexOf(user);
  const selector = user.bjt_phone || user.name || String(index + 1);
  const result = await refreshAllStatuses({ selector, source: 'web' });
  const item = result.results[0];
  writeAuditEvent('status_refresh_requested', {
    account: getAccountLabel(user, index),
    actor,
    result: item?.success ? 'success' : 'failure',
    source: 'web',
  }, { level: item?.success ? 'info' : 'error' });
  if (!item?.success) {
    throw new WebServiceError(`进京证状态刷新失败：${item?.error || '未知错误'}`, 502);
  }
  return result;
}

export async function refreshDashboardStatuses({ actor = null } = {}) {
  const result = await refreshAllStatuses({ source: 'web' });
  writeAuditEvent('status_refresh_requested', {
    actor,
    result: result.failed === 0 ? 'success' : 'partial_failure',
    succeeded_count: result.succeeded,
    failed_count: result.failed,
    source: 'web',
  }, { level: result.failed > 0 ? 'warning' : 'info' });
  return result;
}

export async function reloginDashboardAccount(
  accountId,
  input,
  { actor = null, loginFn = login, scopePhone = null } = {},
) {
  let user = null;
  try {
    ({ user } = getAccountById(accountId, scopePhone));
    const password = validatePassword(input?.password);
    const token = await loginFn(user.bjt_phone, password);
    updateUser({ auth: token, bjt_pwd: password }, user.bjt_phone);
    writeAuditEvent('account_reauthenticated', {
      account: getAccountLabel(user),
      actor,
      phone: user.bjt_phone,
      result: 'success',
      source: 'web',
    });
    return { updated: true };
  } catch (error) {
    writeWebFailure('account_reauthenticated', error, { actor, user });
    if (error instanceof WebServiceError) throw error;
    throw new WebServiceError(`北京通登录失败：${getErrorMessage(error)}`, 400);
  }
}

export function removeDashboardAccount(accountId, { actor = null, scopePhone = null } = {}) {
  let user = null;
  try {
    ({ user } = getAccountById(accountId, scopePhone));
    const removed = removeUser(user.bjt_phone);
    writeAuditEvent('account_removed', {
      account: getAccountLabel(removed),
      actor,
      phone: removed.bjt_phone,
      result: 'success',
      source: 'web',
    });
    return { removed: true };
  } catch (error) {
    writeWebFailure('account_removed', error, {
      account_id: accountId,
      actor,
      user,
    });
    throw error;
  }
}

function validateVehicleInput(input) {
  const plate = String(input.licenseNumber || '').trim().toUpperCase();
  const engine = String(input.engineNumber || '').trim();
  const brand = String(input.brand || '').trim();
  const registrationDate = String(input.registrationDate || '').trim();
  const licensePlateType = String(
    input.licensePlateType || (plate.length >= 8 ? '52' : '02'),
  );
  const vehicleType = String(input.vehicleType || '01');
  if (!/^[\u4e00-\u9fa5A-Z0-9]{7,8}$/.test(plate)) {
    throw new WebServiceError('车牌格式不正确，应为 7 或 8 位', 400);
  }
  if (!engine || engine.length > 32) {
    throw new WebServiceError('请填写有效的发动机号后 6 位', 400);
  }
  if (!brand || brand.length > 64) {
    throw new WebServiceError('请填写有效的品牌型号', 400);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(registrationDate)) {
    throw new WebServiceError('注册日期格式应为 YYYY-MM-DD', 400);
  }
  if (!PLATE_TYPES.has(licensePlateType)) {
    throw new WebServiceError('不支持的号牌类型', 400);
  }
  if (!VEHICLE_TYPES.has(vehicleType)) {
    throw new WebServiceError('不支持的车辆类型', 400);
  }
  return {
    licenseNumber: plate,
    engineNumber: engine,
    brand,
    registrationDate,
    licensePlateType,
    vehicleType,
  };
}

export async function addDashboardVehicle(
  accountId,
  input,
  { actor = null, scopePhone = null } = {},
) {
  let user = null;
  try {
    ({ user } = getAccountById(accountId, scopePhone));
    const vehicle = validateVehicleInput(input);
    const api = createApi(user);
    await api.addVehicle(vehicleToApiDict(vehicle));
    const rawVehicles = await api.listVehicles();
    if (!user.preferred_vehicle && rawVehicles.length === 1) {
      updateUser({ preferred_vehicle: vehicle.licenseNumber }, user.bjt_phone);
    }
    writeAuditEvent('vehicle_added', {
      account: getAccountLabel(user),
      actor,
      result: 'success',
      plate: vehicle.licenseNumber,
      plate_type: vehicle.licensePlateType,
      vehicle_type: vehicle.vehicleType,
      source: 'web',
    });
    return { licenseNumber: vehicle.licenseNumber };
  } catch (error) {
    writeWebFailure('vehicle_added', error, {
      account_id: accountId,
      actor,
      plate: input?.licenseNumber || null,
      user,
    });
    throw error;
  }
}

export async function removeDashboardVehicle(
  accountId,
  vehicleId,
  { actor = null, scopePhone = null } = {},
) {
  let user = null;
  let vehicle = null;
  try {
    ({ user } = getAccountById(accountId, scopePhone));
    const api = createApi(user);
    const vehicles = (await api.listVehicles()).map(parseVehicle);
    vehicle = vehicles.find((item) => item.vehicleId === vehicleId);
    if (!vehicle) {
      throw new WebServiceError('车辆不存在或已经删除', 404);
    }
    await api.deleteVehicle(vehicleId);
    const updates = {};
    if (user.preferred_vehicle === vehicle.licenseNumber) {
      updates.preferred_vehicle = '';
    }
    if (Object.keys(updates).length > 0) {
      updateUser(updates, user.bjt_phone);
    }
    writeAuditEvent('vehicle_removed', {
      account: getAccountLabel(user),
      actor,
      result: 'success',
      plate: vehicle.licenseNumber,
      source: 'web',
    });
    return { licenseNumber: vehicle.licenseNumber };
  } catch (error) {
    writeWebFailure('vehicle_removed', error, {
      account_id: accountId,
      actor,
      plate: vehicle?.licenseNumber || null,
      user,
      vehicle_id: vehicleId,
    });
    throw error;
  }
}

export function updateDashboardAccount(
  accountId,
  input,
  { actor = null, scopePhone = null } = {},
) {
  let user = null;
  try {
    const account = getAccountById(accountId, scopePhone);
    ({ user } = account);
    const updates = {};
    if (Object.hasOwn(input, 'name')) {
      const name = validateAccountName(input.name);
      if (
        account.users.some(
          (candidate) => candidate !== user && candidate.name?.trim() === name,
        )
      ) {
        throw new WebServiceError('账号名称已存在，请使用其他名称', 409);
      }
      updates.name = name;
    }
    if (Object.hasOwn(input, 'autoRenew')) {
      if (typeof input.autoRenew !== 'boolean') {
        throw new WebServiceError('自动续签开关必须是布尔值', 400);
      }
      if (input.autoRenew && !isUserTripProfileConfigured(user, getSystemDefaultTripProfile())) {
        throw new WebServiceError('请先配置完整的出行信息，再开启自动续签', 400);
      }
      updates.auto_renew = input.autoRenew;
    }
    if (Object.hasOwn(input, 'entryType')) {
      updates.entry_type = validateEntryType(input.entryType);
    }
    if (Object.hasOwn(input, 'preferredVehicle')) {
      const preferredVehicle = String(input.preferredVehicle || '').trim();
      if (
        preferredVehicle &&
        !/^[\u4e00-\u9fa5A-Z0-9]{7,8}$/.test(preferredVehicle)
      ) {
        throw new WebServiceError('首选车牌格式不正确', 400);
      }
      updates.preferred_vehicle = preferredVehicle;
    }
    if (Object.hasOwn(input, 'emailRecipient')) {
      // Email notification is optional; an empty value turns delivery off.
      const emailRecipient = validateEmailRecipient(input.emailRecipient);
      updates.email_recipient = emailRecipient;
      // A stored test result describes the *old* address, so drop it instead
      // of showing "已送达" against an address that was never tested.
      if (emailRecipient !== (user.email_recipient || '')) {
        updates.email_test = emailRecipient
          ? null
          : { error: null, status: 'skipped', tested_at: null };
      }
    }
    if (Object.keys(updates).length === 0) {
      throw new WebServiceError('没有可更新的配置', 400);
    }
    updateUser(updates, user.bjt_phone);
    writeAuditEvent('config_changed', {
      account: getAccountLabel(user),
      actor,
      result: 'success',
      changed_fields: Object.keys(updates),
      source: 'web',
    });
    return { updated: true };
  } catch (error) {
    writeWebFailure('config_changed', error, {
      account_id: accountId,
      actor,
      attempted_fields: Object.keys(input || {}),
      user,
    });
    throw error;
  }
}

export function updateDashboardTripProfile(
  accountId,
  input,
  { actor = null, scopePhone = null } = {},
) {
  let user = null;
  try {
    ({ user } = getAccountById(accountId, scopePhone));
    const tripProfileMode = input?.tripProfileMode || 'custom';
    if (!['default', 'custom'].includes(tripProfileMode)) {
      throw new WebServiceError('请选择使用系统默认或自定义出行配置', 400);
    }
    const tripProfile = tripProfileMode === 'default'
      ? getSystemDefaultTripProfile()
      : createTripProfile(input);
    updateUser({
      trip_profile_mode: tripProfileMode,
      trip_profile: tripProfileMode === 'custom' ? tripProfile : null,
    }, user.bjt_phone);
    writeAuditEvent('trip_profile_changed', {
      account: getAccountLabel(user),
      actor,
      result: 'success',
      profile_source: tripProfileMode,
      area: tripProfile?.destination.area,
      district_code: tripProfile?.destination.district_code,
      purpose_code: tripProfile?.purpose.code,
      source: 'web',
    });
    return { tripProfile, tripProfileMode, updated: true };
  } catch (error) {
    writeWebFailure('trip_profile_changed', error, {
      account_id: accountId,
      actor,
      user,
    });
    if (error instanceof WebServiceError) throw error;
    throw new WebServiceError(getErrorMessage(error), 400);
  }
}

export function updateDashboardDefaultTripProfile(
  input,
  { actor = null } = {},
) {
  let tripProfile;
  try {
    tripProfile = { ...createTripProfile(input), source: 'default' };
    setSystemDefaultTripProfile(tripProfile);
    writeAuditEvent('default_trip_profile_changed', {
      actor,
      result: 'success',
      area: tripProfile.destination.area,
      district_code: tripProfile.destination.district_code,
      purpose_code: tripProfile.purpose.code,
      source: 'web',
    });
    return { defaultTripProfile: tripProfile, updated: true };
  } catch (error) {
    const serviceError = error instanceof WebServiceError
      ? error
      : new WebServiceError(getErrorMessage(error), 400);
    writeWebFailure('default_trip_profile_changed', serviceError, { actor });
    throw serviceError;
  }
}

export async function runDashboardRenewal(
  accountId,
  input,
  { actor = null, scopePhone = null } = {},
) {
  let user = null;
  const plate = String(input.licenseNumber || '').trim();
  try {
    ({ user } = getAccountById(accountId, scopePhone));
    const api = createApi(user);
    if (!plate) {
      throw new WebServiceError('请选择要检查的车辆', 400);
    }
    const dryRun = input.dryRun === true;
    if (input.entryType && !ENTRY_TYPES.has(input.entryType)) {
      throw new WebServiceError('进京证类型只能是六环内或六环外', 400);
    }
    const tripProfile = input.tripProfile
      ? createTripProfile(input.tripProfile)
      : null;
    const operation = () => applyPermit(
      api,
      user,
      plate,
      input.entryType || undefined,
      { dryRun, tripProfile },
    );
    const result = dryRun
      ? await operation()
      : await withRenewalLock(user, operation);
    writeAuditEvent(
      result.applied
        ? 'renewal_submitted'
        : dryRun
          ? 'renewal_dry_run'
          : 'renewal_skipped',
      {
        account: getAccountLabel(user),
        actor,
        result: 'success',
        reason: result.reason,
        plate,
        apply_date: result.applyDate || null,
        confirmation: result.applied
          ? result.confirmed
            ? 'confirmed'
            : 'pending'
          : null,
        source: 'web',
      },
    );
    return {
      applied: result.applied,
      dryRun: result.dryRun === true,
      reason: result.reason,
      message: result.message,
      applyDate: result.applyDate || null,
      confirmed: result.confirmed === true,
    };
  } catch (error) {
    writeWebFailure('renewal_failed', error, {
      account_id: accountId,
      actor,
      plate: plate || null,
      user,
    });
    if (error instanceof RenewalLockError) {
      throw new WebServiceError(error.message, 409);
    }
    throw error;
  }
}

/**
 * Map a scoped session's phone to the identifier its audit rows were written
 * under. Audit events record `getAccountLabel(user)`, which prefers the
 * account's display name over the phone, so filtering by phone alone would
 * silently hide a renamed account's own history.
 */
function resolveScopedAccountKey(scopePhone) {
  const users = getUsers({ initializedOnly: true });
  const index = users.findIndex((user) => user.bjt_phone === scopePhone);
  if (index < 0) return scopePhone;
  return getAccountLabel(users[index], index) || scopePhone;
}

function getAuditAccountDisplayNames() {
  const accountNames = new Map();
  for (const [index, user] of getUsers({ initializedOnly: true }).entries()) {
    const label = getAccountLabel(user, index);
    const phone = String(user.bjt_phone || '');
    for (const key of [label, maskPhone(label)]) {
      if (key) accountNames.set(key, label);
    }
    for (const key of [phone, maskPhone(phone)]) {
      if (key) accountNames.set(key, phone);
    }
  }
  return accountNames;
}

export function getDashboardAudit(options = {}, { scopePhone = null } = {}) {
  // A scoped user may only query their own account's events, regardless of the
  // `account` filter they send. Their real phone is not exposed via the API, so
  // match on the set of identifiers the audit log may have written: the raw
  // phone, its masked form, and the account label the web layer used.
  const scopedAccount = scopePhone ? resolveScopedAccountKey(scopePhone) : null;
  const data = queryAuditEvents({
    since: options.since || '30d',
    account: scopedAccount ?? (options.account || null),
    event: options.event || null,
    events: options.events
      ? String(options.events).split(',').filter(Boolean)
      : null,
    status: options.status || null,
    page: options.page || 1,
    pageSize: options.pageSize || options.limit || 20,
  });
  const accountNames = getAuditAccountDisplayNames();
  return {
    ...data,
    items: data.items.map((item) => ({
      ...item,
      account: accountNames.get(item.account) || item.account,
    })),
  };
}

export class WebServiceError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.name = 'WebServiceError';
    this.statusCode = statusCode;
  }
}
