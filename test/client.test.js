import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { hostContribution, clientContribution } from '../typert.js';

// client.js is a classic browser script (loaded through __ModuleLoader__).
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

function loadClient(storage) {
  const sandbox = {
    window: { localStorage: storage },
    module: { exports: {} },
  };
  vm.runInNewContext(source, sandbox);
  return sandbox.module.exports;
}

function createMemoryStorage() {
  const entries = new Map();
  return {
    entries,
    get length() { return entries.size; },
    key(index) { return [...entries.keys()][index] ?? null; },
    getItem(key) { return entries.has(key) ? entries.get(key) : null; },
    setItem(key, value) { entries.set(key, String(value)); },
    removeItem(key) { entries.delete(key); },
  };
}

function createFakeRemote(initial = []) {
  const items = initial.slice();
  return {
    items,
    async list() { return { ok: true, value: { items: items.slice() } }; },
    async add(text) {
      if (items.some(item => item.text === text)) return { ok: true, value: { error: 'duplicate' } };
      const item = { id: `id_${items.length + 1}`, text, createdAt: Date.now(), order: items.length };
      items.push(item);
      return { ok: true, value: { item } };
    },
    async updatePrompt(id, text) {
      const index = items.findIndex(item => item.id === id);
      if (index === -1) return { ok: true, value: { error: 'notFound' } };
      if (items.some(item => item.id !== id && item.text === text)) {
        return { ok: true, value: { error: 'duplicate' } };
      }
      items[index] = { ...items[index], text };
      return { ok: true, value: { item: items[index] } };
    },

    async deletePrompt(id) {
      const index = items.findIndex(item => item.id === id);
      if (index === -1) return { ok: true, value: { error: 'notFound' } };
      items.splice(index, 1);
      return { ok: true, value: { ok: true } };
    },
    async reorder(ids) {
      if (ids.length !== items.length) return { ok: true, value: { error: 'invalid-order' } };
      const byId = new Map(items.map(item => [item.id, item]));
      items.length = 0;
      for (const id of ids) items.push(byId.get(id));
      return { ok: true, value: { ok: true } };
    },
    async importItems(entries) {
      items.push(...entries);
      return { ok: true, value: { items: items.slice() } };
    },
  };
}

test('remoteContribution matches the Host Typert descriptors and uses strict codecs', () => {
  const { remoteContribution } = loadClient(createMemoryStorage());
  assert.equal(remoteContribution.package, 'dsh-promptslot');
  assert.deepEqual(
    JSON.parse(JSON.stringify(remoteContribution.descriptors.map(d => d.method))),
    ['list', 'add', 'updatePrompt', 'deletePrompt', 'reorder', 'importItems'],
  );
  for (const descriptor of remoteContribution.descriptors) {
    assert.equal(descriptor.namespace, 'promptSlot');
    assert.equal(descriptor.service, 'promptSlot');
    assert.equal(descriptor.invocation.kind, 'direct');
    assert.equal(descriptor.result.mode, 'strict');
    assert.equal(typeof descriptor.result.create, 'function');
    for (const parameter of descriptor.parameters) {
      assert.equal(parameter.source, 'json');
      assert.equal(parameter.codec.mode, 'strict');
      assert.equal(typeof parameter.codec.create, 'function');
    }
  }
  assert.deepEqual(
    JSON.parse(JSON.stringify(remoteContribution.descriptors.map(d => d.id))),
    hostContribution.invocations.map(d => d.id),
  );
  assert.deepEqual(clientContribution.descriptors, hostContribution.invocations);
});

// Names the Client gateway's RemoteNamespaceService already owns. `ctx.remote.$mount()`
// rejects a descriptor whose method matches any of these, failing the whole mount.
// Mirrors dsh-api-gateway src/client/index.ts (REMOTE_NAMESPACE_FIELDS + class members).
const GATEWAY_RESERVED_NAMES = [
  'ctx', 'empty', 'invokeRemote', 'methods', 'name', 'namespace',
  'assertMethodAvailable', 'has', 'installDirect', 'installScoped', 'remove',
  'constructor', 'toString', 'valueOf',
];

test('remote method names avoid the Client gateway namespace reserved names', () => {
  const { remoteContribution } = loadClient(createMemoryStorage());
  const methods = new Set([
    ...remoteContribution.descriptors.map(d => d.method),
    ...clientContribution.descriptors.map(d => d.method),
    ...hostContribution.invocations.map(d => d.method),
  ]);
  assert.deepEqual([...methods].sort(), ['add', 'deletePrompt', 'importItems', 'list', 'reorder', 'updatePrompt']);
  for (const method of methods) {
    assert.equal(GATEWAY_RESERVED_NAMES.includes(method), false, `${method} collides with the namespace service`);
  }
});

test('createRemotePromptStore maps RemoteResult and business errors', async () => {
  const remote = createFakeRemote([
    { id: 'a', text: 'alpha', createdAt: 1, order: 0 },
    { id: 'b', text: 'beta', createdAt: 2, order: 1 },
  ]);
  const { createRemotePromptStore } = loadClient(createMemoryStorage());
  const store = createRemotePromptStore(Promise.resolve(remote));

  const listed = await store.list();
  assert.equal(listed.error, null);
  assert.deepEqual(listed.items.map(item => item.text), ['alpha', 'beta']);

  const added = await store.add('gamma');
  assert.equal(added.status, 'ok');
  assert.equal(added.item.text, 'gamma');
  assert.equal((await store.add('gamma')).code, 'duplicate');
  assert.equal((await store.remove('a')).status, 'ok');
  assert.equal((await store.remove('a')).code, 'notFound');
  assert.equal((await store.reorder(['b', added.item.id])).status, 'ok');
  assert.deepEqual((await store.list()).items.map(item => item.id), ['b', added.item.id]);
  assert.equal((await store.reorder(['b'])).code, 'invalid-order');
});

test('createRemotePromptStore updates a prompt and maps business errors', async () => {
  const remote = createFakeRemote([
    { id: 'a', text: 'alpha', createdAt: 1, order: 0 },
    { id: 'b', text: 'beta', createdAt: 2, order: 1 },
  ]);
  const { createRemotePromptStore } = loadClient(createMemoryStorage());
  const store = createRemotePromptStore(Promise.resolve(remote));

  const updated = await store.update('a', 'alpha v2');
  assert.equal(updated.status, 'ok');
  assert.equal(updated.item.text, 'alpha v2');
  assert.deepEqual((await store.list()).items.map(item => item.text), ['alpha v2', 'beta']);

  assert.equal((await store.update('a', 'beta')).code, 'duplicate');
  const unchanged = await store.update('a', 'alpha v2');
  assert.equal(unchanged.status, 'ok');

  assert.equal((await store.update('missing', 'x')).code, 'notFound');

  const broken = createRemotePromptStore(Promise.resolve(null));
  assert.equal((await broken.update('a', 'x')).code, 'remote-unavailable');
});

test('createRemotePromptStore reports unavailable service instead of throwing', async () => {
  const { createRemotePromptStore } = loadClient(createMemoryStorage());
  const store = createRemotePromptStore(Promise.resolve(null));
  assert.equal((await store.list()).error, 'remote-unavailable');
  assert.equal((await store.add('x')).code, 'remote-unavailable');

  const broken = createRemotePromptStore(Promise.reject(new Error('offline')));
  assert.equal((await broken.list()).error, 'remote-unavailable');
  assert.equal((await broken.remove('a')).code, 'remote-unavailable');
});

test('migrateLegacyPrompts imports legacy localStorage entries once and clears them', async () => {
  const storage = createMemoryStorage();
  storage.setItem('dsh.promptslot.v1.old1', JSON.stringify({
    version: 1, id: 'old1', text: 'older', createdAt: 10,
  }));
  storage.setItem('dsh.promptslot.v1.bad', '{not json');
  storage.setItem('unrelated', 'keep me');

  const remote = createFakeRemote();
  const { migrateLegacyPrompts, MIGRATED_KEY } = loadClient(storage);
  await migrateLegacyPrompts(remote);
  assert.equal(remote.items.length, 1);
  assert.equal(remote.items[0].text, 'older');
  assert.equal(storage.getItem('dsh.promptslot.v1.old1'), null);
  assert.equal(storage.getItem('dsh.promptslot.v1.bad'), null);
  assert.equal(storage.getItem(MIGRATED_KEY), '1');
  assert.equal(storage.getItem('unrelated'), 'keep me');

  storage.setItem('dsh.promptslot.v1.later', JSON.stringify({
    version: 1, id: 'later', text: 'ignored', createdAt: 20,
  }));
  await migrateLegacyPrompts(remote);
  assert.equal(remote.items.length, 1);
  assert.equal(storage.getItem('dsh.promptslot.v1.later') !== null, true);
});

test('migrateLegacyPrompts keeps legacy copies when the Host call fails', async () => {
  const storage = createMemoryStorage();
  storage.setItem('dsh.promptslot.v1.old1', JSON.stringify({
    version: 1, id: 'old1', text: 'older', createdAt: 10,
  }));
  const { migrateLegacyPrompts, MIGRATED_KEY } = loadClient(storage);
  await migrateLegacyPrompts({ importItems: async () => ({ ok: false, error: { code: 'offline' } }) });
  assert.equal(storage.getItem('dsh.promptslot.v1.old1') !== null, true);
  assert.equal(storage.getItem(MIGRATED_KEY), null);
});
