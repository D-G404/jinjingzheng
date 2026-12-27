import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createAuthenticatedApi } from './authenticated-api.js';
import { getConfigDir, getSelectedUsers, getAccountLabel } from './config-manager.js';
import { parseStateData } from './models.js';
import { writeAuditEvent } from './audit-logger.js';

const STATUS_CACHE_FILE = 'status-cache.json';

function getCachePath() {
  return join(getConfigDir(), STATUS_CACHE_FILE);
}

export function loadStatusCache() {
  const path = getCachePath();
  if (!existsSync(path)) return { accounts: {} };
  try {
    const cache = JSON.parse(readFileSync(path, 'utf8'));
    return cache?.accounts && typeof cache.accounts === 'object'
      ? cache
      : { accounts: {} };
  } catch {
    return { accounts: {} };
  }
}

function saveStatusCache(cache) {
  const path = getCachePath();
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temporaryPath, JSON.stringify(cache, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    chmodSync(temporaryPath, 0o600);
    renameSync(temporaryPath, path);
    chmodSync(path, 0o600);
  } catch (error) {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    throw error;
  }
}

function accountKey(user, index) {
  return user.bjt_phone || user.name || String(index + 1);
}

export async function refreshAccountStatus(user, index) {
  const api = createAuthenticatedApi(user);
  const { state } = await api.loadHomePageData();
  return {
    account: getAccountLabel(user, index),
    refreshedAt: new Date().toISOString(),
    state: parseStateData(state),
  };
}

export async function refreshAllStatuses({ selector = null, source = 'manual' } = {}) {
  const users = getSelectedUsers(selector);
  const cache = loadStatusCache();
  const results = [];

  for (const [index, user] of users.entries()) {
    const key = accountKey(user, index);
    try {
      const snapshot = await refreshAccountStatus(user, index);
      cache.accounts[key] = { ...snapshot, error: null };
      results.push({ account: snapshot.account, success: true });
      writeAuditEvent('status_refreshed', {
        account: snapshot.account,
        result: 'success',
        source,
      });
    } catch (error) {
      const previous = cache.accounts[key] || {};
      const message = error instanceof Error ? error.message : String(error);
      cache.accounts[key] = {
        ...previous,
        account: getAccountLabel(user, index),
        error: message,
        failedAt: new Date().toISOString(),
      };
      results.push({ account: getAccountLabel(user, index), success: false, error: message });
      writeAuditEvent('status_refresh_failed', {
        account: getAccountLabel(user, index),
        result: 'failure',
        error: message,
        source,
      }, { level: 'error' });
    }
  }

  saveStatusCache(cache);
  return {
    failed: results.filter((result) => !result.success).length,
    results,
    succeeded: results.filter((result) => result.success).length,
    total: results.length,
  };
}

export function getCachedAccountStatus(user, index) {
  return loadStatusCache().accounts[accountKey(user, index)] || null;
}
