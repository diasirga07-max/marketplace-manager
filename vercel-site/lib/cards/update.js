'use strict';

// One way to change a stored value: store.update (lib/cards/blob-store.js) repeats fn on the fresh value when another
// request was faster. A store without update (tests) is read and written in two steps.
async function updateValue(store, key, fallback, fn) {
  if (store.update) return store.update(key, fallback, fn);
  const value = await fn(await store.getValue(key, fallback, { fresh: true }));
  const saved = await store.set(key, value);
  if (saved && saved.persisted === false && store.durable && store.durable()) throw new Error(`Не удалось сохранить: ${saved.reason}`);
  return value;
}

// fn(list) changes the list in place; its result is returned.
async function updateList(store, key, fn, { read = (x) => x, write = (x) => x } = {}) {
  let result;
  await updateValue(store, key, [], async (value) => {
    const list = (Array.isArray(value) ? value : []).map(read);
    result = await fn(list);
    return write(list);
  });
  return result;
}

module.exports = { updateList, updateValue };
