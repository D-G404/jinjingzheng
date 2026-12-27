import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { saveConfig } from '../src/lib/config-manager.js';
import { loadStatusCache, refreshAllStatuses } from '../src/lib/status-cache.js';

test('persists successful account status while retaining prior data after a refresh failure', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'auto-bj-pass-status-cache-'));
  process.env.AUTO_BJ_PASS_CONFIG_DIR = configDir;
  const originalFetch = globalThis.fetch;
  let fail = false;

  try {
    saveConfig({
      users: [{
        name: '状态账号',
        auth: 'test-token',
        bjt_phone: '13800000001',
        bjt_pwd: 'password',
      }],
    });
    globalThis.fetch = async (url) => {
      if (fail) throw new Error('temporary network failure');
      if (url.endsWith('/pro/applyRecordController/stateList')) {
        return {
          json: async () => ({
            code: 200,
            data: { bzclxx: [{ hphm: '京A12345', bzxx: [] }] },
          }),
        };
      }
      return { json: async () => ({ code: 200, data: {} }) };
    };

    const first = await refreshAllStatuses();
    assert.equal(first.succeeded, 1);
    const initialSnapshot = loadStatusCache().accounts['13800000001'];
    assert.equal(initialSnapshot.state.vehicles[0].licenseNumber, '京A12345');

    fail = true;
    const second = await refreshAllStatuses();
    assert.equal(second.failed, 1);
    const retainedSnapshot = loadStatusCache().accounts['13800000001'];
    assert.equal(retainedSnapshot.state.vehicles[0].licenseNumber, '京A12345');
    assert.match(retainedSnapshot.error, /temporary network failure/);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.AUTO_BJ_PASS_CONFIG_DIR;
    rmSync(configDir, { recursive: true, force: true });
  }
});
