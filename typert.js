/**
 * Typert Remote descriptors for the `promptSlot` Host service.
 *
 * The Client mounts the same descriptors with `ctx.remote.$mount()`, so both
 * sides share one wire contract: `promptSlot/{list,add,updatePrompt,deletePrompt,reorder,importItems}`.
 *
 * The wire name is `deletePrompt`, not `remove`: the Client gateway's namespace
 * service has its own `remove(kind, method, token)` method, and `$mount` rejects
 * any remote method whose name collides with it.
 * Codecs are plain zod-compatible `{ parse }` factories (no runtime imports),
 * which keeps this hand-written source-mode plugin free of compiler artifacts.
 */
const PACKAGE = 'dsh-promptslot';
const SERVICE = 'promptSlot';
const NAMESPACE = 'promptSlot';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function strictCodec(name, parse) {
  return {
    mode: 'strict',
    typeSymbol: `${PACKAGE}#${name}`,
    create: () => ({ parse }),
  };
}

function parseString(value) {
  if (typeof value !== 'string') throw new TypeError('promptSlot: expected a string');
  return value;
}

function parseItems(value) {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new TypeError('promptSlot: expected a prompt list');
  }
  return value;
}

function parseResult(value) {
  if (!isRecord(value) || (!('ok' in value) && !('item' in value) && !('error' in value))) {
    throw new TypeError('promptSlot: expected a prompt result');
  }
  return value;
}

function parseEntries(value) {
  if (!Array.isArray(value)) throw new TypeError('promptSlot: expected an array of prompt entries');
  return value;
}

const C_STRING = strictCodec('String', parseString);
const C_ITEMS = strictCodec('PromptList', parseItems);
const C_RESULT = strictCodec('PromptResult', parseResult);
const C_ENTRIES = strictCodec('PromptEntries', parseEntries);

function parameter(name, codec) {
  return { name, wire: name, source: 'json', codec };
}

function descriptor(method, parameters, result) {
  return {
    id: `${PACKAGE}#${NAMESPACE}/${method}`,
    service: SERVICE,
    namespace: NAMESPACE,
    method,
    invocation: { kind: 'direct' },
    parameters,
    result,
  };
}

/** `ctx.typert.register()` contribution owned by the Host plugin fiber. */
export const hostContribution = {
  package: PACKAGE,
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: [
    descriptor('list', [], C_ITEMS),
    descriptor('add', [parameter('text', C_STRING)], C_RESULT),
    descriptor('updatePrompt', [parameter('id', C_STRING), parameter('text', C_STRING)], C_RESULT),
    descriptor('deletePrompt', [parameter('id', C_STRING)], C_RESULT),
    descriptor('reorder', [parameter('ids', C_ENTRIES)], C_RESULT),
    descriptor('importItems', [parameter('entries', C_ENTRIES)], C_ITEMS),
  ],
};

/** `ctx.remote.$mount()` contribution used by the Client plugin. */
export const clientContribution = {
  package: PACKAGE,
  descriptors: hostContribution.invocations,
};
