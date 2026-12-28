/**
 * Host half of the `dsh-promptslot` bundle.
 *
 * Owns the `promptslot` storageDomain (schema-validated, atomic JSON in
 * `$DSH_HOME/storages/promptslot.json` via `dsh-storage-json`) and exposes a
 * `promptSlot` Typert Remote service so the browser UI can read and mutate the
 * same library across browsers, tabs, and sessions.
 */
import { createPromptLogic, DOMAIN_NAME, DOMAIN_VERSION, TABLE_NAME, recordSchema } from './store-model.js';
import { hostContribution } from './typert.js';

export function apply(ctx) {
  // `storageDomain` and `typert` are Host services; the inner callback runs once
  // both are available and its effects are disposed together with this plugin.
  ctx.inject(['storageDomain', 'typert'], (hostCtx) => {
    const spec = {
      name: DOMAIN_NAME,
      version: DOMAIN_VERSION,
      layout: 'single',
      // The table's values are validated by `recordSchema` on every write, so a
      // malformed record can never be persisted.
      tables: {
        [TABLE_NAME]: { valueSchema: recordSchema },
      },
    };

    // A single promise that resolves to the domain logic. Every service method
    // awaits it, so calls made before the backend is ready are queued rather
    // than rejected, and the domain is opened at most once.
    const ready = hostCtx.storageDomain.open(spec).then((domain) => {
      // Close the domain when the plugin fiber is disposed.
      hostCtx.effect(() => () => domain.close(), 'promptslot: close domain');
      return createPromptLogic(domain.table(TABLE_NAME));
    });

    // Thin async wrappers over `createPromptLogic`; all validation and error
    // codes live in `store-model.js`.
    const service = {
      async list() {
        return { items: (await ready).list() };
      },
      async add(text) {
        return (await ready).add(text);
      },
      async updatePrompt(id, text) {
        return (await ready).update(id, text);
      },
      async deletePrompt(id) {
        return (await ready).remove(id);
      },
      async reorder(ids) {
        return (await ready).reorder(ids);
      },
      async importItems(entries) {
        return (await ready).importItems(entries);
      },
    };

    // `typertRemote` marks `service` as the implementation behind the Typert
    // descriptors registered below. It is non-enumerable and read-only so it is
    // not mistaken for a plain service property.
    Object.defineProperty(service, 'typertRemote', {
      configurable: false,
      enumerable: false,
      writable: false,
      value: { service, serviceKey: 'promptSlot', namespace: 'promptSlot' },
    });

    // `provide` makes `promptSlot` an injectable Host service; `typert.register`
    // publishes the wire contract so the browser Client can mount the same one.
    hostCtx.provide('promptSlot', service);
    hostCtx.typert.register(hostContribution);
  }, 'promptslot: host');
}
