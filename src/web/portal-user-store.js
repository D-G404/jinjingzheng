/**
 * Portal user store.
 *
 * Stores self-service login accounts for the public dashboard. Each record is
 * keyed by the user's 北京通 (Beijing Tong) phone number and only holds a
 * scrypt hash of the password they chose — never the password itself.
 *
 * The managed business account (auth token, bjt_pwd, vehicles, ...) continues
 * to live in config.json; this file only answers "may this phone log in?".
 */

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

const FILE_VERSION = 1;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const KEY_BYTES = 64;
const SALT_BYTES = 16;
const PHONE_PATTERN = /^1\d{10}$/;
const SALT_PATTERN = /^[a-f0-9]{32}$/;
const HASH_PATTERN = /^[a-f0-9]{128}$/;

function isValidEntry(entry) {
  return (
    entry &&
    PHONE_PATTERN.test(String(entry.phone || '')) &&
    SALT_PATTERN.test(String(entry.salt || '')) &&
    HASH_PATTERN.test(String(entry.passwordHash || '')) &&
    typeof entry.createdAt === 'string'
  );
}

async function hashPassword(password, salt) {
  return Buffer.from(
    await scryptAsync(String(password), Buffer.from(salt, 'hex'), KEY_BYTES),
  );
}

/**
 * File-backed store of portal logins. Mirrors SessionStore's durability
 * approach: write to a temp file, fsync-by-rename, then chmod 0600.
 */
export class PortalUserStore {
  constructor({ filePath = '', now = () => Date.now() } = {}) {
    this.filePath = filePath;
    this.now = now;
    this.users = this.load();
  }

  load() {
    if (!this.filePath || !existsSync(this.filePath)) return new Map();
    if (statSync(this.filePath).size > MAX_FILE_BYTES) {
      throw new Error(`门户账号文件过大: ${this.filePath}`);
    }
    let payload;
    try {
      payload = JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      throw new Error(
        `无法读取门户账号文件 ${this.filePath}: ${
          error instanceof Error ? error.message : error
        }`,
      );
    }
    if (payload?.version !== FILE_VERSION || !Array.isArray(payload.users)) {
      throw new Error(`门户账号文件格式无效: ${this.filePath}`);
    }
    const users = new Map();
    for (const entry of payload.users) {
      if (!isValidEntry(entry)) {
        throw new Error(`门户账号文件包含无效记录: ${this.filePath}`);
      }
      users.set(entry.phone, {
        createdAt: entry.createdAt,
        lastLoginAt: typeof entry.lastLoginAt === 'string' ? entry.lastLoginAt : null,
        passwordHash: entry.passwordHash,
        phone: entry.phone,
        salt: entry.salt,
      });
    }
    chmodSync(this.filePath, 0o600);
    return users;
  }

  persist(users) {
    if (!this.filePath) return;
    const parentDir = dirname(this.filePath);
    mkdirSync(parentDir, { mode: 0o700, recursive: true });
    chmodSync(parentDir, 0o700);
    const temporaryPath =
      `${this.filePath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
    const payload = {
      users: [...users.values()].sort((left, right) =>
        left.phone.localeCompare(right.phone)),
      version: FILE_VERSION,
    };
    try {
      writeFileSync(temporaryPath, JSON.stringify(payload, null, 2), {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      });
      chmodSync(temporaryPath, 0o600);
      renameSync(temporaryPath, this.filePath);
      chmodSync(this.filePath, 0o600);
    } catch (error) {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
      throw error;
    }
  }

  has(phone) {
    return this.users.has(String(phone || ''));
  }

  get(phone) {
    const entry = this.users.get(String(phone || ''));
    return entry ? { ...entry } : null;
  }

  count() {
    return this.users.size;
  }

  /** Create a login record. Caller must have validated the phone already. */
  async create(phone, password) {
    const normalizedPhone = String(phone || '').trim();
    if (!PHONE_PATTERN.test(normalizedPhone)) {
      throw new Error('手机号格式不正确');
    }
    if (this.users.has(normalizedPhone)) {
      throw new Error('该手机号已注册');
    }
    const salt = randomBytes(SALT_BYTES).toString('hex');
    const passwordHash = (await hashPassword(password, salt)).toString('hex');
    const entry = {
      createdAt: new Date(this.now()).toISOString(),
      lastLoginAt: null,
      passwordHash,
      phone: normalizedPhone,
      salt,
    };
    const next = new Map(this.users);
    next.set(normalizedPhone, entry);
    this.persist(next);
    this.users = next;
    return { ...entry };
  }

  /** Constant-time password check. Returns the entry on success, else null. */
  async verify(phone, password) {
    const entry = this.users.get(String(phone || ''));
    if (!entry) {
      // Burn comparable time so a missing phone is not distinguishable by timing.
      await hashPassword(String(password || ''), '00'.repeat(SALT_BYTES));
      return null;
    }
    const actual = await hashPassword(String(password || ''), entry.salt);
    const expected = Buffer.from(entry.passwordHash, 'hex');
    if (actual.length !== expected.length) return null;
    return timingSafeEqual(actual, expected) ? { ...entry } : null;
  }

  /** Overwrite the stored password (used after a successful 北京通 re-login). */
  async setPassword(phone, password) {
    const normalizedPhone = String(phone || '');
    const entry = this.users.get(normalizedPhone);
    if (!entry) return false;
    const salt = randomBytes(SALT_BYTES).toString('hex');
    const passwordHash = (await hashPassword(password, salt)).toString('hex');
    const next = new Map(this.users);
    next.set(normalizedPhone, { ...entry, passwordHash, salt });
    this.persist(next);
    this.users = next;
    return true;
  }

  touchLogin(phone) {
    const normalizedPhone = String(phone || '');
    const entry = this.users.get(normalizedPhone);
    if (!entry) return false;
    const next = new Map(this.users);
    next.set(normalizedPhone, {
      ...entry,
      lastLoginAt: new Date(this.now()).toISOString(),
    });
    this.persist(next);
    this.users = next;
    return true;
  }

  remove(phone) {
    const normalizedPhone = String(phone || '');
    if (!this.users.has(normalizedPhone)) return false;
    const next = new Map(this.users);
    next.delete(normalizedPhone);
    this.persist(next);
    this.users = next;
    return true;
  }
}