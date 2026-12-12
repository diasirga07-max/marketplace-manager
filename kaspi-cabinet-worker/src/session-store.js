'use strict';

// Сессия кабинета (Playwright storageState: cookies + localStorage) в одном файле.
// Пароль в этот файл не попадает, но cookies дают доступ к кабинету,
// поэтому файл пишется с правами 600 и лежит в папке, которая не уходит в git.

const fs = require('node:fs/promises');
const path = require('node:path');

function isStorageState(value) {
  return Boolean(value && typeof value === 'object' && Array.isArray(value.cookies) && Array.isArray(value.origins || []));
}

function createSessionStore(file) {
  async function load() {
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8'));
      return isStorageState(value) ? value : null;
    } catch {
      return null;
    }
  }

  async function save(state) {
    if (!isStorageState(state)) throw new Error('Неверный формат сессии');
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
    await fs.rename(tmp, file);
    await fs.chmod(file, 0o600).catch(() => {});
    return { savedAt: Date.now() };
  }

  async function clear() {
    await fs.rm(file, { force: true });
  }

  return { file, load, save, clear };
}

module.exports = { createSessionStore, isStorageState };
