import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPromptLogic, recordSchema, parseLegacyRecord, sortItems,
  MAX_ITEMS, MAX_LENGTH, LEGACY_PREFIX,
} from '../store-model.js';

function createTable() {
  const rows = new Map();
  return {
    rows,
    entries() { return rows.entries(); },
    get(key) { return rows.get(key); },
    async put(key, value) { rows.set(key, recordSchema.parse(value)); },
    async delete(key) { return rows.delete(key); },
  };
}

const plain = value => JSON.parse(JSON.stringify(value));

test('recordSchema validates every durable field', () => {
  const valid = { id: 'abc_1', text: '  keep\nnewlines  ', createdAt: 12, order: -1 };
  assert.deepEqual(plain(recordSchema.parse(valid)), valid);
  for (const bad of [
    null, [], 'text', { ...valid, id: 'bad/id' }, { ...valid, text: '   ' },
    { ...valid, text: 'a'.repeat(MAX_LENGTH + 1) }, { ...valid, createdAt: 'now' },
    { ...valid, order: NaN },
  ]) {
    assert.throws(() => recordSchema.parse(bad));
  }
});

test('add preserves exact text, appends to the end, and rejects invalid input', async () => {
  const logic = createPromptLogic(createTable());
  const first = await logic.add('  first line\n  second line  ', { createdAt: 10 });
  const second = await logic.add('second prompt', { createdAt: 20 });
  assert.equal(first.error, undefined);
  assert.equal(second.error, undefined);
  assert.notEqual(first.item.id, second.item.id);
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['  first line\n  second line  ', 'second prompt']);
  assert.equal((await logic.add('')).error, 'empty');
  assert.equal((await logic.add(' \n\t ')).error, 'empty');
  assert.equal((await logic.add(123)).error, 'empty');
  assert.equal((await logic.add('a'.repeat(MAX_LENGTH + 1))).error, 'tooLong');
  assert.equal((await logic.add('second prompt')).error, 'duplicate');
  assert.equal((await logic.add('  second prompt  ')).error, undefined);
});

test('add enforces the item limit and remove frees a slot', async () => {
  const logic = createPromptLogic(createTable());
  const added = await logic.add('x'.repeat(MAX_LENGTH));
  assert.equal(added.error, undefined);
  for (let index = 1; index < MAX_ITEMS; index += 1) {
    assert.equal((await logic.add(`prompt ${index}`)).error, undefined);
  }
  assert.equal(logic.list().length, MAX_ITEMS);
  assert.equal((await logic.add('one too many')).error, 'tooMany');
  assert.equal((await logic.remove(added.item.id)).ok, true);
  assert.equal((await logic.remove(added.item.id)).error, 'notFound');
  assert.equal((await logic.remove('bad/id!')).error, 'notFound');
  assert.equal((await logic.add('now fits')).error, undefined);
});

test('update changes text in place, preserving id/createdAt/order', async () => {
  const logic = createPromptLogic(createTable());
  const a = await logic.add('alpha', { createdAt: 10 });
  const b = await logic.add('beta', { createdAt: 20 });
  const result = await logic.update(a.item.id, 'alpha edited');
  assert.equal(result.error, undefined);
  assert.equal(result.item.id, a.item.id);
  assert.equal(result.item.createdAt, 10);
  assert.equal(result.item.order, a.item.order);
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['alpha edited', 'beta']);
  const [first] = logic.list();
  assert.equal(first.id, a.item.id);
  assert.equal(first.order, 0);
  assert.equal(first.createdAt, 10);
});

test('update rejects invalid text, duplicates of others, and missing ids', async () => {
  const logic = createPromptLogic(createTable());
  const a = await logic.add('alpha', { createdAt: 1 });
  await logic.add('beta', { createdAt: 2 });

  assert.equal((await logic.update(a.item.id, '')).error, 'empty');
  assert.equal((await logic.update(a.item.id, '   ')).error, 'empty');
  assert.equal((await logic.update(a.item.id, 123)).error, 'empty');
  assert.equal((await logic.update(a.item.id, 'x'.repeat(MAX_LENGTH + 1))).error, 'tooLong');
  assert.equal((await logic.update(a.item.id, 'beta')).error, 'duplicate');
  // Saving the record's own unchanged text is not a duplicate.
  assert.equal((await logic.update(a.item.id, 'alpha')).error, undefined);
  assert.equal((await logic.update('does-not-exist', 'x')).error, 'notFound');
  assert.equal((await logic.update('bad/id!', 'x')).error, 'notFound');

  // Failed validation never mutates the stored text.
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['alpha', 'beta']);
});

test('reorder persists display order and new prompts append to the end', async () => {
  const logic = createPromptLogic(createTable());
  const a = await logic.add('a', { createdAt: 1 });
  const b = await logic.add('b', { createdAt: 2 });
  const c = await logic.add('c', { createdAt: 3 });
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['a', 'b', 'c']);

  assert.equal((await logic.reorder([a.item.id, c.item.id, b.item.id])).ok, true);
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['a', 'c', 'b']);

  await logic.add('d', { createdAt: 4 });
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['a', 'c', 'b', 'd']);
});

test('reorder rejects invalid permutations without changing state', async () => {
  const logic = createPromptLogic(createTable());
  const a = await logic.add('a', { createdAt: 1 });
  const b = await logic.add('b', { createdAt: 2 });
  const before = plain(logic.list().map(item => item.text));
  assert.equal((await logic.reorder([a.item.id])).error, 'invalid-order');
  assert.equal((await logic.reorder([a.item.id, a.item.id])).error, 'invalid-order');
  assert.equal((await logic.reorder([a.item.id, 'unknown'])).error, 'invalid-order');
  assert.equal((await logic.reorder(null)).error, 'invalid-order');
  assert.deepEqual(plain(logic.list().map(item => item.text)), before);
});

test('importItems migrates legacy entries once, skipping invalid ones', async () => {
  const logic = createPromptLogic(createTable());
  const imported = await logic.importItems([
    { id: 'old1', text: 'older', createdAt: 10 },
    { id: 'old2', text: 'newer', createdAt: 20 },
    { id: 'bad/id', text: 'skip', createdAt: 30 },
    { id: 'dup', text: 'x'.repeat(MAX_LENGTH + 1), createdAt: 40 },
    { id: 'old1', text: 'duplicate id', createdAt: 50 },
  ]);
  assert.deepEqual(plain(imported.items.map(item => item.text)), ['older', 'newer']);
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['older', 'newer']);

  assert.equal((await logic.reorder(['old2', 'old1'])).ok, true);
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['newer', 'older']);
  // A later import is a no-op; it must not reset the user's chosen order.
  assert.equal((await logic.importItems([{ id: 'other', text: 'other', createdAt: 99 }])).items.length, 2);
  assert.deepEqual(plain(logic.list().map(item => item.text)), ['newer', 'older']);
});

test('parseLegacyRecord and sortItems handle old records without order', () => {
  const good = parseLegacyRecord(JSON.stringify({
    version: 1, id: 'old1', text: 'older', createdAt: 10,
  }), LEGACY_PREFIX + 'old1');
  assert.deepEqual(plain(good), { id: 'old1', text: 'older', createdAt: 10, order: null });
  assert.equal(parseLegacyRecord('{not json', LEGACY_PREFIX + 'bad'), null);
  assert.equal(parseLegacyRecord(JSON.stringify({ version: 2, id: 'x', text: 'x', createdAt: 1 }), LEGACY_PREFIX + 'x'), null);
  assert.equal(parseLegacyRecord(JSON.stringify({ version: 1, id: 'x', text: 'x', createdAt: 1 }), LEGACY_PREFIX + 'y'), null);

  const sorted = sortItems([
    { id: 'a', text: 'a', createdAt: 10, order: null },
    { id: 'b', text: 'b', createdAt: 20, order: null },
    { id: 'c', text: 'c', createdAt: 30, order: 2 },
    { id: 'd', text: 'd', createdAt: 1, order: 1 },
  ]);
  assert.deepEqual(plain(sorted.map(item => item.id)), ['d', 'c', 'a', 'b']);
});
