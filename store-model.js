/**
 * Shared prompt-slot data model for the Host domain layer and unit tests.
 *
 * Records live in the `promptslot` storageDomain (`single` layout, table
 * `prompts`), keyed by an opaque id. Every record carries an explicit `order`
 * so drag reordering is durable and independent of creation time.
 */
export const DOMAIN_NAME = 'promptslot';
export const TABLE_NAME = 'prompts';
export const DOMAIN_VERSION = 1;
export const MAX_ITEMS = 100;
export const MAX_LENGTH = 20000;
export const LEGACY_PREFIX = 'dsh.promptslot.v1.';
export const MIGRATED_KEY = 'dsh.promptslot.migrated.v1';

export function codePointLength(text) {
  return Array.from(text).length;
}

export function normalizeId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : null;
}

/** Zod-compatible runtime validator used as the domain table's `valueSchema`. */
export const recordSchema = {
  parse(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError('promptslot: record must be an object');
    }
    if (normalizeId(value.id) !== value.id) {
      throw new TypeError('promptslot: invalid record id');
    }
    if (typeof value.text !== 'string' || value.text.trim().length === 0
      || codePointLength(value.text) > MAX_LENGTH) {
      throw new TypeError('promptslot: invalid record text');
    }
    if (typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt < 0) {
      throw new TypeError('promptslot: invalid createdAt');
    }
    if (typeof value.order !== 'number' || !Number.isFinite(value.order)) {
      throw new TypeError('promptslot: invalid order');
    }
    return {
      id: value.id,
      text: value.text,
      createdAt: value.createdAt,
      order: value.order,
    };
  },
};

/** Parse one legacy `localStorage` entry for one-time import. */
export function parseLegacyRecord(raw, key) {
  if (typeof raw !== 'string') return null;
  let data;
  try { data = JSON.parse(raw); } catch (_error) { return null; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.version !== 1) return null;
  const id = key.slice(LEGACY_PREFIX.length);
  if (normalizeId(id) !== data.id) return null;
  if (typeof data.text !== 'string' || data.text.trim().length === 0
    || codePointLength(data.text) > MAX_LENGTH) return null;
  if (typeof data.createdAt !== 'number' || !Number.isFinite(data.createdAt)) return null;
  const order = typeof data.order === 'number' && Number.isFinite(data.order) ? data.order : null;
  return { id: data.id, text: data.text, createdAt: data.createdAt, order };
}

/**
 * Stable display order.
 *
 * Records with an explicit `order` sort by it, ascending. Records without one
 * (legacy entries not yet through `importItems`) come after every explicitly
 * ordered record, sorted oldest-first by `createdAt`. Ties fall back to
 * oldest-first by `createdAt`, then by id.
 */
export function sortItems(items) {
  return items.slice().sort((a, b) => {
    const ao = a.order !== null ? a.order : null;
    const bo = b.order !== null ? b.order : null;
    const byOrder = ao !== null && bo !== null ? ao - bo
      : ao !== null ? -1
        : bo !== null ? 1
          : 0;
    return byOrder || (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
}

/**
 * Business logic over a `KvTable`-compatible handle (`entries`, `get`, `put`,
 * `delete`). Every mutation awaits backend durability before returning.
 */
export function createPromptLogic(table) {
  function list() {
    const items = [];
    for (const [, record] of table.entries()) items.push(record);
    return sortItems(items);
  }

  async function add(text, options = {}) {
    if (typeof text !== 'string' || text.trim().length === 0) return { error: 'empty' };
    if (codePointLength(text) > MAX_LENGTH) return { error: 'tooLong' };
    const current = list();
    if (current.some(item => item.text === text)) return { error: 'duplicate' };
    if (current.length >= MAX_ITEMS) return { error: 'tooMany' };
    let id = newId();
    for (let attempt = 0; attempt < 10 && table.get(id) !== undefined; attempt += 1) id = newId();
    if (table.get(id) !== undefined) return { error: 'write-failed' };
    // `createdAt` is monotonically increasing even when two prompts are added in
    // the same millisecond, so chronological order is a stable total order.
    const newest = current.reduce((acc, item) => Math.max(acc, item.createdAt), 0);
    const createdAt = options.createdAt !== undefined
      ? options.createdAt
      : Math.max(Date.now(), newest + 1);
    // New prompts append to the end: one step above the current largest `order`.
    const maxOrder = current.reduce((acc, item) => Math.max(acc, item.order), -1);
    const item = { id, text, createdAt, order: maxOrder + 1 };
    await table.put(id, item);
    return { item };
  }

  /**
   * Edit an existing prompt's text in place, preserving id, createdAt and
   * order. The new text follows the same validation as `add`; duplicate
   * detection excludes the record being edited, so saving its unchanged text
   * is not a conflict.
   */
  async function update(id, text) {
    if (normalizeId(id) !== id) return { error: 'notFound' };
    const current = list();
    const existing = current.find(item => item.id === id);
    if (!existing) return { error: 'notFound' };
    if (typeof text !== 'string' || text.trim().length === 0) return { error: 'empty' };
    if (codePointLength(text) > MAX_LENGTH) return { error: 'tooLong' };
    if (current.some(item => item.id !== id && item.text === text)) return { error: 'duplicate' };
    const updated = { ...existing, text };
    await table.put(id, updated);
    return { item: updated };
  }

  async function remove(id) {
    if (normalizeId(id) !== id) return { error: 'notFound' };
    const removed = await table.delete(id);
    return removed ? { ok: true } : { error: 'notFound' };
  }

  /**
   * Replace the whole order with a complete permutation of the current ids.
   *
   * Validates the entire list before writing anything, so a bad request never
   * leaves the library half-reordered. Only records whose order actually
   * changes are written, which keeps a reorder from rewriting every row.
   * `order` is renumbered to `0..n-1` to keep values compact.
   */
  async function reorder(orderedIds) {
    if (!Array.isArray(orderedIds)) return { error: 'invalid-order' };
    const current = list();
    if (orderedIds.length !== current.length) return { error: 'invalid-order' };
    const byId = new Map(current.map(item => [item.id, item]));
    const seen = new Set();
    for (const id of orderedIds) {
      if (normalizeId(id) !== id || !byId.has(id) || seen.has(id)) return { error: 'invalid-order' };
      seen.add(id);
    }
    for (let index = 0; index < orderedIds.length; index += 1) {
      const item = byId.get(orderedIds[index]);
      if (item.order !== index) await table.put(item.id, { ...item, order: index });
    }
    return { ok: true };
  }

  /**
   * One-time import of legacy browser-local entries, only into an empty domain.
   *
   * If the domain already holds prompts, the import is a no-op and the current
   * list is returned unchanged; this protects a library that was populated from
   * another browser. Invalid or duplicate entries are skipped individually,
    * and the accepted set is stored oldest-first with compact `order` values.
   */
  async function importItems(entries) {
    if (!Array.isArray(entries)) return { error: 'invalid-order' };
    const current = list();
    if (current.length > 0) return { items: current };
    const accepted = [];
    const seen = new Set();
    for (const raw of entries.slice(0, MAX_ITEMS)) {
      if (!raw || typeof raw !== 'object') continue;
      const id = normalizeId(raw.id);
      if (id === null || seen.has(id)) continue;
      if (typeof raw.text !== 'string' || raw.text.trim().length === 0
        || codePointLength(raw.text) > MAX_LENGTH) continue;
      if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt) || raw.createdAt < 0) continue;
      seen.add(id);
      accepted.push({
        id,
        text: raw.text,
        createdAt: raw.createdAt,
        order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : raw.createdAt,
      });
    }
    const sorted = sortItems(accepted);
    for (let index = 0; index < sorted.length; index += 1) {
      await table.put(sorted[index].id, { ...sorted[index], order: index });
    }
    return { items: list() };
  }

  return { list, add, update, remove, reorder, importItems };
}
