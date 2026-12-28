/**
 * dsh-promptslot — Client half.
 *
 * Adds a `prompt` chip to the composer tool row (`conversation.input.left`).
 * The drop-down opens centered above the trigger and shows the Host-owned
 * `promptslot` storageDomain library through `ctx.remote.promptSlot`, so
 * prompts follow the DSH Host across browsers and sessions. It supports add,
 * remove, drag reorder, 1–9 quick insertion, and inserts a prompt into the
 * active composer draft through the public `inputActions` surface (no DOM
 * scraping and no auto-send).
 *
 * This file is a classic browser script loaded through `window.__ModuleLoader__`
 * (see the bottom of the file), so it cannot `import` the Host's ESM modules.
 * The few pieces shared with `store-model.js` / `typert.js` are therefore
 * duplicated here on purpose, and `test/client.test.js` locks the copies in
 * sync. Do not "de-duplicate" them into an import.
 *
 * Section map:
 *   1. Runtime state and remote diagnostics
 *   2. Locale dictionaries (zh / en)
 *   3. Validation helpers and legacy-record parsing
 *   4. Typert Remote descriptors and the async remote store
 *   5. Legacy localStorage migration
 *   6. Error text mapping
 *   7. Styles and icons
 *   8. The `PromptSlotButton` component
 *   9. Module registration (CommonJS for tests, __ModuleLoader__ for the browser)
 */
(function (root) {
  'use strict';

  const NS = 'dsh-promptslot';
  const PREFIX = 'dsh.promptslot.v1.';
  const MIGRATED_KEY = 'dsh.promptslot.migrated.v1';
  const VERSION = 1;
  const MAX_ITEMS = 100;
  const MAX_LENGTH = 20000;
  const STYLE_ID = 'dsh-promptslot-styles';

  // ---------------------------------------------------------------------------
  // 1. Runtime state and remote diagnostics
  // ---------------------------------------------------------------------------

  // Populated with the shared module-table instances when the Client factory runs.
  let runtimeReact = null;
  let runtimeCreatePortal = null;
  let h = null;
  let lastRemoteError = null;

  function recordRemoteError(detail) {
    const clean = String(detail || 'unknown').replace(/\s+/g, ' ').trim().slice(0, 160);
    if (clean === lastRemoteError) return;
    lastRemoteError = clean;
    if (root.console && typeof root.console.warn === 'function') {
      root.console.warn('[dsh-promptslot] remote call failed:', clean);
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Locale dictionaries (zh / en)
  //
  // Registered with `ctx.locale.register(NS, { zh, en })`. Keys must stay
  // identical across every language; `errorText` maps a store error code to the
  // matching `err*` key.
  // ---------------------------------------------------------------------------

  const zh = {
    button: 'prompt',
    buttonCount: 'prompt（{count} 条）',
    title: '暂存的提示词',
    count: '{count} 条',
    close: '关闭',
    empty: '还没有暂存的提示词。点击下方「新增提示词」保存常用提示词。',
    add: '新增提示词',
    addTitle: '新增提示词',
    editTitle: '编辑提示词',
    placeholder: '输入要暂存的提示词，支持多行…',
    save: '保存',
    saveChanges: '保存修改',
    cancel: '取消',
    edit: '编辑',
    delete: '删除',
    deleteConfirm: '确认删除',
    deleteHint: '再次确认删除这条提示词',
    insertHint: '点击插入到当前输入框',
    shortcut: '按 {n} 插入',
    shortcutHint: '按 1–9 插入 · 拖拽排序',
    dragHint: '拖拽排序',
    locked: '输入框正在处理消息，暂时无法插入',
    insertFailed: '插入失败，请检查输入框状态后重试',
    errEmpty: '请输入提示词内容',
    errTooLong: '单条提示词最多 {max} 个字符',
    errTooMany: '最多暂存 {max} 条提示词',
    errDuplicate: '这条提示词已经暂存过了',
    errRemote: '无法连接 DSH 服务端，请稍后重试',
    errNotFound: '这条提示词已被删除',
    errInvalidOrder: '排序数据无效，请刷新后重试',
  };

  const en = {
    button: 'prompt',
    buttonCount: 'prompt ({count})',
    title: 'Saved prompts',
    count: '{count} saved',
    close: 'Close',
    empty: 'No saved prompts yet. Choose "Add prompt" below to keep one handy.',
    add: 'Add prompt',
    addTitle: 'Add a prompt',
    editTitle: 'Edit prompt',
    placeholder: 'Write the prompt to save; line breaks are kept…',
    save: 'Save',
    saveChanges: 'Save changes',
    cancel: 'Cancel',
    edit: 'Edit',
    delete: 'Delete',
    deleteConfirm: 'Confirm delete',
    deleteHint: 'Confirm deleting this prompt',
    insertHint: 'Click to insert into the current input box',
    shortcut: 'Press {n} to insert',
    shortcutHint: 'Press 1–9 to insert · Drag to reorder',
    dragHint: 'Drag to reorder',
    locked: 'The input box is busy and cannot accept prompts right now',
    insertFailed: 'Insertion failed. Check the input box and try again.',
    errEmpty: 'Enter some prompt text first',
    errTooLong: 'A prompt can hold at most {max} characters',
    errTooMany: 'At most {max} prompts can be saved',
    errDuplicate: 'This prompt is already saved',
    errRemote: 'Cannot reach the DSH host; please try again',
    errNotFound: 'This prompt was already deleted',
    errInvalidOrder: 'Invalid order; refresh and try again',
  };

  // ---------------------------------------------------------------------------
  // 3. Validation helpers and legacy-record parsing
  //
  // Mirrors `store-model.js`. Kept as a copy because this script cannot import.
  // ---------------------------------------------------------------------------

  function codePointLength(text) {
    return Array.from(text).length;
  }

  /** Short single-line label for accessible names and tooltips of long prompts. */
  function previewLabel(text, limit) {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > limit ? flat.slice(0, limit) + '…' : flat;
  }

  function normalizeId(id) {
    return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : null;
  }

  function parseLegacyRecord(raw, key) {
    if (typeof raw !== 'string') return null;
    let data;
    try { data = JSON.parse(raw); } catch (_error) { return null; }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
    if (data.version !== VERSION) return null;
    const suffix = key.slice(PREFIX.length);
    if (normalizeId(suffix) !== data.id) return null;
    if (typeof data.text !== 'string' || data.text.trim().length === 0) return null;
    if (codePointLength(data.text) > MAX_LENGTH) return null;
    if (typeof data.createdAt !== 'number' || !Number.isFinite(data.createdAt)) return null;
    const order = typeof data.order === 'number' && Number.isFinite(data.order) ? data.order : null;
    return { id: data.id, text: data.text, createdAt: data.createdAt, order };
  }

  // ---------------------------------------------------------------------------
  // 4. Typert Remote descriptors and the async remote store
  //
  // `remoteContribution` is mounted with `ctx.remote.$mount()` and must match
  // `typert.js`'s `hostContribution.invocations` exactly: same methods, same
  // parameter order, same wire names.
  // ---------------------------------------------------------------------------

  function strictCodec(name, parse) {
    return { mode: 'strict', typeSymbol: NS + '#' + name, create: () => ({ parse }) };
  }

  function parseString(value) {
    if (typeof value !== 'string') throw new TypeError('promptSlot: expected a string');
    return value;
  }

  function parseItems(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.items)) {
      throw new TypeError('promptSlot: expected a prompt list');
    }
    return value;
  }

  function parseResult(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || (!('ok' in value) && !('item' in value) && !('error' in value))) {
      throw new TypeError('promptSlot: expected a prompt result');
    }
    return value;
  }

  function parseEntries(value) {
    if (!Array.isArray(value)) throw new TypeError('promptSlot: expected an array');
    return value;
  }

  const C_STRING = strictCodec('String', parseString);
  const C_ITEMS = strictCodec('PromptList', parseItems);
  const C_RESULT = strictCodec('PromptResult', parseResult);
  const C_ENTRIES = strictCodec('PromptEntries', parseEntries);

  function makeDescriptor(method, parameters, result) {
    return {
      id: NS + '#promptSlot/' + method,
      service: 'promptSlot',
      namespace: 'promptSlot',
      method,
      invocation: { kind: 'direct' },
      parameters,
      result,
    };
  }

  function param(name, codec) {
    return { name, wire: name, source: 'json', codec };
  }

  /** Must stay in sync with typert.js hostContribution.invocations. */
  const remoteContribution = {
    package: NS,
    descriptors: [
      makeDescriptor('list', [], C_ITEMS),
      makeDescriptor('add', [param('text', C_STRING)], C_RESULT),
      makeDescriptor('updatePrompt', [param('id', C_STRING), param('text', C_STRING)], C_RESULT),
      makeDescriptor('deletePrompt', [param('id', C_STRING)], C_RESULT),
      makeDescriptor('reorder', [param('ids', C_ENTRIES)], C_RESULT),
      makeDescriptor('importItems', [param('entries', C_ENTRIES)], C_ITEMS),
    ],
  };

  /** Async store backed by the Host `promptSlot` Typert Remote service. */
  function createRemotePromptStore(remotePromise) {
    async function call(method, ...args) {
      let remote;
      try { remote = await remotePromise; } catch (error) {
        recordRemoteError('mount: ' + (error && error.message ? error.message : error));
        return { status: 'error', code: 'remote-unavailable' };
      }
      if (!remote || typeof remote[method] !== 'function') {
        recordRemoteError('method ' + method + ' unavailable');
        return { status: 'error', code: 'remote-unavailable' };
      }
      let response;
      try { response = await remote[method](...args); } catch (_error) {
        recordRemoteError(method + ' threw: ' + (_error && _error.message ? _error.message : _error));
        return { status: 'error', code: 'remote-unavailable' };
      }
      if (!response || response.ok !== true) {
        const err = response && response.error;
        recordRemoteError(method + ': ' + (err && (err.code || err.message)
          ? [err.code, err.message].filter(Boolean).join(' / ')
          : 'no ok response'));
        return { status: 'error', code: 'remote-unavailable' };
      }
      lastRemoteError = null;
      return { status: 'ok', value: response.value };
    }

    async function list() {
      const result = await call('list');
      if (result.status !== 'ok') return { items: [], error: result.code };
      return { items: Array.isArray(result.value.items) ? result.value.items : [], error: null };
    }

    async function add(text) {
      const result = await call('add', text);
      if (result.status !== 'ok') return { status: 'error', code: result.code };
      if (result.value.error) return { status: 'error', code: result.value.error };
      if (!result.value.item) return { status: 'error', code: 'remote-unavailable' };
      return { status: 'ok', item: result.value.item };
    }

    async function update(id, text) {
      const result = await call('updatePrompt', id, text);
      if (result.status !== 'ok') return { status: 'error', code: result.code };
      if (result.value.error) return { status: 'error', code: result.value.error };
      if (!result.value.item) return { status: 'error', code: 'remote-unavailable' };
      return { status: 'ok', item: result.value.item };
    }

    async function remove(id) {
      const result = await call('deletePrompt', id);
      if (result.status !== 'ok') return { status: 'error', code: result.code };
      if (result.value.error) return { status: 'error', code: result.value.error };
      return { status: 'ok' };
    }

    async function reorder(orderedIds) {
      const result = await call('reorder', orderedIds);
      if (result.status !== 'ok') return { status: 'error', code: result.code };
      if (result.value.error) return { status: 'error', code: result.value.error };
      return { status: 'ok' };
    }

    return { list, add, update, remove, reorder };
  }

  // ---------------------------------------------------------------------------
  // 5. Legacy localStorage migration
  //
  // Before prompts moved to the Host domain they lived in the browser's
  // localStorage under `dsh.promptslot.v1.<id>`. On first load with a working
  // remote, every valid legacy entry is imported into the Host and the browser
  // copies are removed. A `migrated` flag makes this run once per browser.
  // ---------------------------------------------------------------------------

  /** One-time import of legacy browser-local prompts into the Host domain. */
  async function migrateLegacyPrompts(remote) {
    let storage;
    try { storage = root.localStorage; } catch (_error) { return; }
    if (!storage) return;
    try {
      if (storage.getItem(MIGRATED_KEY) === '1') return;
    } catch (_error) { return; }
    const entries = [];
    const keysToDelete = [];
    try {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (typeof key !== 'string' || key.indexOf(PREFIX) !== 0) continue;
        const raw = storage.getItem(key);
        const record = parseLegacyRecord(raw, key);
        if (record !== null) entries.push(record);
        keysToDelete.push(key);
      }
    } catch (_error) { return; }
    if (entries.length === 0) {
      try { storage.setItem(MIGRATED_KEY, '1'); } catch (_error) { /* ignore */ }
      return;
    }
    try {
      const response = await remote.importItems(entries);
      if (!response || response.ok !== true) return;
      for (const key of keysToDelete) {
        try { storage.removeItem(key); } catch (_error) { /* keep legacy copy */ }
      }
      try { storage.setItem(MIGRATED_KEY, '1'); } catch (_error) { /* ignore */ }
    } catch (_error) { /* retry on next load */ }
  }

  // ---------------------------------------------------------------------------
  // 6. Error text mapping
  //
  // Translates a store error code (`empty`, `tooLong`, `remote-unavailable`, …)
  // into a localized sentence. Unknown codes fall back to the generic host
  // error so a new code on the Host never renders as blank text.
  // ---------------------------------------------------------------------------

  function errorText(code, t) {
    switch (code) {
      case 'empty': return t('errEmpty');
      case 'tooLong': return t('errTooLong', { max: MAX_LENGTH });
      case 'tooMany': return t('errTooMany', { max: MAX_ITEMS });
      case 'duplicate': return t('errDuplicate');
      case 'notFound': return t('errNotFound');
      case 'invalid-order': return t('errInvalidOrder');
      case 'remote-unavailable':
        return lastRemoteError
          ? t('errRemote') + '（' + lastRemoteError + '）'
          : t('errRemote');
      default: return t('errRemote');
    }
  }

  // ---------------------------------------------------------------------------
  // 7. Styles and icons
  //
  // All colours come from the host `--dsw-*` theme tokens so the panel follows
  // light/dark themes. `installStyles` is reference-counted: the <style> element
  // is created on first use and removed when the last consumer disposes.
  // ---------------------------------------------------------------------------

  const CSS = `
.ps-root{position:relative;display:inline-flex;align-items:center;flex:none;}
.ps-trigger{
  position:relative;display:inline-flex;flex:none;align-items:center;justify-content:center;
  height:28px;min-width:46px;padding:0 10px;border:0;border-radius:var(--dsw-radius-sm);
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);
  font-family:inherit;font-size:13px;font-weight:500;line-height:20px;white-space:nowrap;cursor:pointer;
  transition:background-color .14s ease,color .14s ease;
}
.ps-trigger:hover,.ps-trigger:focus-visible{
  color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-active);
}
.ps-trigger.ps-open{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary);}
.ps-trigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}
.ps-panel{
  position:fixed;z-index:120;box-sizing:border-box;
  display:flex;flex-direction:column;gap:4px;margin:0;padding:6px;
  border:0;border-radius:14px;overflow:auto;
  background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);
  box-shadow:var(--dsw-elevation-prominent);
  --dsw-elevation-stroke-color:var(--dsw-alias-border-l1);
  --dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);
  font-family:var(--dsw-font-family);
  color:var(--dsw-alias-label-primary);
  animation:ps-in .12s ease-out;
}
@keyframes ps-in{from{opacity:0;transform:translateY(-4px) scale(.985);}to{opacity:1;transform:none;}}
.ps-head{display:flex;flex:none;align-items:center;gap:6px;padding:4px 6px 6px;}
.ps-title{font-size:13px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);}
.ps-count{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);}
.ps-head-spacer{flex:1;}
.ps-icon-btn{
  display:inline-flex;flex:none;align-items:center;justify-content:center;
  width:24px;height:24px;padding:0;border:0;border-radius:7px;
  background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;
}
.ps-icon-btn:hover,.ps-icon-btn:focus-visible{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}
.ps-icon-btn:focus-visible,.ps-btn:focus-visible,.ps-item:focus-visible,.ps-textarea:focus-visible{
  outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px;
}
.ps-banner{
  flex:none;margin:0 4px;padding:7px 9px;border-radius:8px;
  font-size:11.5px;line-height:16px;
  background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-label);
  overflow-wrap:anywhere;
}
.ps-banner.ps-error{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);}
.ps-list-wrap{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:0 2px;}
.ps-list{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none;}
.ps-row{
  position:relative;display:flex;align-items:stretch;gap:2px;border-radius:10px;
  transition:background-color .12s ease,opacity .12s ease;
}
.ps-row:hover{background:var(--dsw-alias-interactive-bg-hover);}
.ps-row.ps-dragging{opacity:.45;}
.ps-row.ps-drop-before::before,.ps-row.ps-drop-after::after{
  content:'';position:absolute;left:8px;right:8px;height:2px;border-radius:2px;
  background:var(--dsw-alias-state-business-primary);pointer-events:none;
}
.ps-row.ps-drop-before::before{top:-1px;}
.ps-row.ps-drop-after::after{bottom:-1px;}
.ps-grip{
  display:inline-flex;flex:none;align-items:center;justify-content:center;
  width:16px;color:var(--dsw-alias-label-tertiary);cursor:grab;opacity:.55;
  touch-action:none;user-select:none;-webkit-user-drag:element;
}
.ps-grip:hover{opacity:1;color:var(--dsw-alias-label-primary);}
.ps-grip:active{cursor:grabbing;}
.ps-num{
  display:inline-flex;flex:none;align-items:center;justify-content:center;align-self:center;
  width:18px;height:18px;margin-left:2px;border-radius:5px;
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);
  font-size:10.5px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;
}
.ps-num.ps-num-none{background:transparent;opacity:.35;}
.ps-item{
  flex:1;min-width:0;display:block;padding:8px 8px;
  border:0;border-radius:10px;background:transparent;text-align:left;
  color:var(--dsw-alias-label-primary);cursor:pointer;
  font-family:inherit;font-size:12.5px;line-height:18px;
}
.ps-item:disabled{cursor:not-allowed;opacity:.55;}
.ps-item-text{
  display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;
  white-space:pre-wrap;overflow-wrap:anywhere;
}
.ps-delete{
  display:inline-flex;flex:none;align-items:center;justify-content:center;
  width:28px;margin:2px 2px 2px 0;padding:0;border:0;border-radius:8px;
  background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;opacity:.7;
}
.ps-delete:hover,.ps-delete:focus-visible{opacity:1;background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);}
.ps-edit{
  display:inline-flex;flex:none;align-items:center;justify-content:center;
  width:28px;margin:2px 0;padding:0;border:0;border-radius:8px;
  background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;opacity:.7;
}
.ps-edit:hover,.ps-edit:focus-visible{opacity:1;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-state-business-primary);}
.ps-confirm{display:flex;flex:none;align-items:center;gap:4px;padding:3px 4px 3px 0;}
.ps-btn{
  display:inline-flex;align-items:center;justify-content:center;gap:5px;
  height:26px;padding:0 9px;border:0;border-radius:8px;
  background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);
  font-family:inherit;font-size:11.5px;line-height:1;cursor:pointer;white-space:nowrap;
}
.ps-btn:hover{background:var(--dsw-alias-interactive-bg-active);}
.ps-btn:disabled{opacity:.5;cursor:not-allowed;}
.ps-btn-danger{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary);}
.ps-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-weight:600;}
.ps-btn-primary:hover{background:var(--dsw-alias-button-primary-hover);}
.ps-empty{padding:20px 14px;text-align:center;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);}
.ps-footer{flex:none;padding:6px 4px 2px;border-top:1px solid var(--dsw-alias-border-l1);}
.ps-add{width:100%;height:34px;justify-content:center;font-size:12.5px;border-radius:10px;}
.ps-footnote{flex:none;padding:5px 6px 1px;text-align:center;font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);}
.ps-form{display:flex;flex-direction:column;gap:8px;padding:2px 2px 4px;}
.ps-textarea{
  width:100%;min-height:86px;max-height:180px;box-sizing:border-box;resize:vertical;
  padding:9px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;
  background:var(--dsw-specific-input-major,var(--dsw-alias-bg-layer-1));
  color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12.5px;line-height:18px;
}
.ps-textarea::placeholder{color:var(--dsw-alias-label-tertiary);}
.ps-form-row{display:flex;align-items:center;gap:6px;}
.ps-hint{flex:1;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary);}
@media (max-width: 480px){.ps-panel{width:min(340px,calc(100vw - 16px));}}
@media (prefers-reduced-motion: reduce){
  .ps-panel,.ps-trigger,.ps-row{animation:none;transition:none;}
}
`;

  let styleUsers = 0;

  function installStyles() {
    let el = root.document.getElementById(STYLE_ID);
    if (!el) {
      el = root.document.createElement('style');
      el.id = STYLE_ID;
      el.textContent = CSS;
      root.document.head.appendChild(el);
    }
    styleUsers += 1;
    return () => {
      styleUsers -= 1;
      if (styleUsers <= 0) {
        styleUsers = 0;
        el.remove();
      }
    };
  }

  function PlusIcon() {
    return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
      h('path', { d: 'M8 3v10M3 8h10', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
  }

  function TrashIcon() {
    return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
      h('path', {
        d: 'M3.5 4.5h9M6 4.5V3.2h4v1.3M4.8 4.5l.6 8.3h5.2l.6-8.3M6.8 7v3.6M9.2 7v3.6',
        stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      }));
  }

  function PencilIcon() {
    return h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
      h('path', {
        d: 'M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z',
        stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      }));
  }

  function CloseIcon() {
    return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
      h('path', { d: 'm4 4 8 8M12 4l-8 8', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' }));
  }

  function GripIcon() {
    return h('svg', { width: 12, height: 14, viewBox: '0 0 12 14', fill: 'currentColor', 'aria-hidden': true },
      h('circle', { cx: 3, cy: 3, r: 1.1 }), h('circle', { cx: 9, cy: 3, r: 1.1 }),
      h('circle', { cx: 3, cy: 7, r: 1.1 }), h('circle', { cx: 9, cy: 7, r: 1.1 }),
      h('circle', { cx: 3, cy: 11, r: 1.1 }), h('circle', { cx: 9, cy: 11, r: 1.1 }));
  }

  // Composer phases during which the draft must not be modified.
  const BUSY_PHASES = ['adjudicating', 'submitting', 'sending'];

  // ---------------------------------------------------------------------------
  // 8. The `PromptSlotButton` component
  //
  // Slot props passed in by the host: `t` (translator), `sessionId`, `useInput`
  // (composer state), `inputActions` (public insert/focus surface) and
  // `useDocumentPortal` (mounts the drop-down outside the toolbar so it is not
  // clipped). The panel is rendered through a portal because `container-type`
  // inside the header changes the containing block for fixed positioning.
  // ---------------------------------------------------------------------------

  // Set synchronously by apply(ctx) before any slot component renders.
  let activeRemotePromise = null;

  function PromptSlotButton({ t, sessionId, useInput, inputActions, useDocumentPortal }) {
    const React = runtimeReact;
    const createPortal = runtimeCreatePortal;
    // Preferred portal hook from the host; falls back to react-dom below.
    const Portal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : null;
    const phase = useInput ? useInput(s => s.phase) : undefined;
    // One store per mount. It resolves the remote on every call, so a mount that
    // finishes late is picked up without recreating the component.
    const store = React.useMemo(() => createRemotePromptStore(activeRemotePromise), []);

    // --- Library data (owned by the Host; refreshed on open/focus/visibility) ---
    const [snapshot, setSnapshot] = React.useState({ items: [], error: null });

    // --- Panel visibility and transient UI state ---
    // `close()` hides the panel and clears transient interaction state, but it
    // preserves the in-progress form (formOpen/draft/editingId) so an accidental
    // Esc, outside click or trigger toggle does not lose unsaved text. The form
    // is reset explicitly by save or cancel through `resetForm()`.
    const [open, setOpen] = React.useState(false);
    const [formOpen, setFormOpen] = React.useState(false);
    const [draft, setDraft] = React.useState('');
    // When non-null, the footer form edits this existing prompt instead of adding.
    const [editingId, setEditingId] = React.useState(null);
    const [error, setError] = React.useState(null);
    // Id of the prompt whose delete button needs a second click to confirm.
    const [confirmId, setConfirmId] = React.useState(null);
    // Fixed-position geometry of the drop-down, set by `updatePosition`.
    const [position, setPosition] = React.useState(null);
    // Id of the row being dragged and the row it is currently hovering over.
    const [dragId, setDragId] = React.useState(null);
    const [dropTarget, setDropTarget] = React.useState(null);

    // --- In-flight request guards (disable buttons while a Remote call runs) ---
    const [saving, setSaving] = React.useState(false);
    const [deleting, setDeleting] = React.useState(false);
    const [reordering, setReordering] = React.useState(false);

    // --- Refs ---
    const triggerRef = React.useRef(null);   // the `prompt` chip
    const panelRef = React.useRef(null);     // the drop-down element
    const textareaRef = React.useRef(null);  // the add-prompt textarea
    const dragRef = React.useRef(null);      // drag source id; read on drop
    const prevSessionRef = React.useRef(sessionId); // detects session switches
    const mountedRef = React.useRef(true);   // suppresses setState after unmount
    const seqRef = React.useRef(0);          // drops stale `refresh` responses
    const dialogId = React.useId ? React.useId() : NS + '-dialog';

    // Prompts may only be inserted while the composer is idle and reachable.
    const editable = Boolean(inputActions) && BUSY_PHASES.indexOf(phase) === -1;
    const items = snapshot.items;
    const refresh = React.useCallback(async () => {
      const seq = ++seqRef.current;
      const next = await store.list();
      if (mountedRef.current && seq === seqRef.current) setSnapshot(next);
      return next;
    }, [store]);

    React.useEffect(() => () => { mountedRef.current = false; }, []);

    const close = React.useCallback((restoreFocus) => {
      setOpen(false);
      // Preserve formOpen/draft/editingId: hiding the panel must not discard an
      // in-progress add or edit. resetForm() clears them on save or cancel.
      setConfirmId(null);
      setError(null);
      dragRef.current = null;
      setDragId(null);
      setDropTarget(null);
      if (restoreFocus && triggerRef.current) triggerRef.current.focus();
    }, []);

    // Explicitly leave the add/edit form and discard its draft. Unlike close(),
    // this is the only path that clears formOpen/draft/editingId.
    const resetForm = React.useCallback(() => {
      setFormOpen(false);
      setDraft('');
      setEditingId(null);
      setError(null);
    }, []);

    React.useEffect(() => {
      if (!open) return undefined;
      const onFocus = () => { refresh(); };
      const onVisibility = () => {
        if (root.document.visibilityState === 'visible') refresh();
      };
      root.addEventListener('focus', onFocus);
      root.document.addEventListener('visibilitychange', onVisibility);
      return () => {
        root.removeEventListener('focus', onFocus);
        root.document.removeEventListener('visibilitychange', onVisibility);
      };
    }, [open, refresh]);

    React.useEffect(() => {
      if (prevSessionRef.current !== sessionId) {
        prevSessionRef.current = sessionId;
        close(false);
      }
    }, [sessionId, close]);

    const updatePosition = React.useCallback(() => {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const vw = root.innerWidth;
      const vh = root.innerHeight;
      const margin = 8;
      const gap = 8;
      const width = Math.max(200, Math.min(360, vw - margin * 2));
      const above = rect.top - gap - margin;
      const below = vh - rect.bottom - gap - margin;
      // Keep the panel centered above the trigger, flipping below only on
      // unusually short viewports where there is no usable room above.
      const placeAbove = above >= 140 || above >= below;
      const maxHeight = Math.max(120, Math.min(480, placeAbove ? above : below));
      let left = rect.left + rect.width / 2 - width / 2;
      if (left < margin) left = margin;
      if (left + width > vw - margin) left = vw - margin - width;
      // Anchor the bottom edge just above the trigger using the panel's real
      // rendered height, not its max-height budget; otherwise short panels
      // float far away from the button.
      const panel = panelRef.current;
      const measured = panel ? panel.offsetHeight : 0;
      const height = Math.max(0, Math.min(measured || maxHeight, maxHeight));
      let top = placeAbove
        ? rect.top - gap - height
        : rect.bottom + gap;
      top = Math.max(margin, Math.min(top, vh - margin - height));
      // Skip the state update when nothing moved, so a scroll or resize that
      // lands on the same geometry does not re-render the panel.
      setPosition((prev) => {
        const unchanged = prev
          && prev.top === top && prev.left === left && prev.width === width
          && prev.maxHeight === maxHeight;
        return unchanged ? prev : { top, left, width, maxHeight };
      });
    }, []);

    React.useLayoutEffect(() => {
      if (!open) return undefined;
      refresh();
      updatePosition();
      root.addEventListener('resize', updatePosition);
      root.addEventListener('scroll', updatePosition, true);
      return () => {
        root.removeEventListener('resize', updatePosition);
        root.removeEventListener('scroll', updatePosition, true);
      };
    }, [open, refresh, updatePosition]);

    // Keep the bottom edge glued to the trigger as prompts are added, removed,
    // or the add-prompt form / textarea changes the panel's height.
    const panelMounted = Boolean(open && position);
    React.useLayoutEffect(() => {
      if (!panelMounted) return undefined;
      updatePosition();
      if (typeof root.ResizeObserver !== 'function' || !panelRef.current) return undefined;
      const observer = new root.ResizeObserver(updatePosition);
      observer.observe(panelRef.current);
      return () => observer.disconnect();
    }, [panelMounted, updatePosition]);

    // Move keyboard focus into the portaled panel once it opens, so Tab stays
    // inside the drop-down instead of walking the rest of the page first.
    const focusPanel = React.useCallback(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const target = formOpen
        ? textareaRef.current
        : panel.querySelector('.ps-icon-btn') || panel.querySelector('.ps-add') || panel;
      (target || panel).focus({ preventScroll: true });
    }, [formOpen]);

    React.useLayoutEffect(() => {
      if (!open || !position) return;
      const panel = panelRef.current;
      const active = root.document.activeElement;
      // Only repair focus that was dropped to <body> by an unmounted control;
      // never pull focus back when the user intentionally moved it elsewhere.
      if (panel && (active === root.document.body || active === null)) focusPanel();
    }, [open, position, formOpen, items.length, confirmId, focusPanel]);

    React.useEffect(() => {
      if (!open) return undefined;
      const onPointerDown = (event) => {
        const target = event.target;
        if (triggerRef.current && triggerRef.current.contains(target)) return;
        if (panelRef.current && panelRef.current.contains(target)) return;
        const focusable = target && typeof target.closest === 'function'
          && target.closest('button, a, input, textarea, [contenteditable], [tabindex]');
        close(!focusable);
      };
      root.document.addEventListener('pointerdown', onPointerDown, true);
      return () => root.document.removeEventListener('pointerdown', onPointerDown, true);
    }, [open, close]);

    React.useEffect(() => {
      if (formOpen && textareaRef.current) textareaRef.current.focus();
    }, [formOpen]);

    React.useEffect(() => {
      if (!open || confirmId === null || items.some(item => item.id === confirmId)) return;
      setConfirmId(null);
    }, [open, confirmId, items]);

    const onKeyDown = React.useCallback((event) => {
      if (!open || event.altKey || event.metaKey || event.ctrlKey) return;
      // Arrow keys roam saved prompt rows without adding hundreds of tab stops.
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
      const panel = panelRef.current;
      if (!panel || (event.target && event.target.tagName === 'TEXTAREA')) return;
      const rows = [...panel.querySelectorAll('.ps-item:not(:disabled)')];
      if (rows.length === 0) return;
      const current = rows.indexOf(event.target);
      let next;
      if (event.key === 'Home') {
        if (current === -1) return;
        next = 0;
      } else if (event.key === 'End') {
        if (current === -1) return;
        next = rows.length - 1;
      }
      else if (event.key === 'ArrowDown') next = current === -1 ? 0 : (current + 1) % rows.length;
      else next = current === -1 ? rows.length - 1 : (current - 1 + rows.length) % rows.length;
      event.preventDefault();
      rows[next].focus({ preventScroll: false });
    }, [open]);

    const handleInsert = React.useCallback((item) => {
      if (!editable) {
        setError(t('locked'));
        return;
      }
      let span;
      try { span = inputActions.captureInsertion(); } catch (_error) { span = null; }
      if (span === null) { setError(t('insertFailed')); return; }
      let ok = false;
      try { ok = inputActions.insertText(item.text, span) === true; } catch (_error) { ok = false; }
      if (!ok) { setError(t('insertFailed')); return; }
      close(false);
      // Hand the keyboard back to the composer with its stored caret, as host
      // insertQuote does for overlay callers.
      try {
        if (typeof inputActions.focus === 'function') inputActions.focus();
      } catch (_error) {
        // The composer may have unmounted while the panel was open.
      }
    }, [editable, inputActions, t, close]);

    // Document-level Escape and 1–9 shortcuts work even when focus has left the panel.
    React.useEffect(() => {
      if (!open) return undefined;
      const onDocKeyDown = (event) => {
        if (event.defaultPrevented) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          close(true);
          return;
        }
        // Only the first nine prompts have shortcut numbers; editable fields
        // keep their digits for normal typing.
        if (!editable || event.metaKey || event.ctrlKey || event.altKey) return;
        if (!/^[1-9]$/.test(event.key || '')) return;
        const target = event.target;
        if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) return;
        const item = items[Number(event.key) - 1];
        if (!item) return;
        event.preventDefault();
        event.stopPropagation();
        handleInsert(item);
      };
      root.document.addEventListener('keydown', onDocKeyDown, true);
      return () => root.document.removeEventListener('keydown', onDocKeyDown, true);
    }, [open, close, editable, items, handleInsert]);

    const handleSave = React.useCallback(async () => {
      if (saving) return;
      setSaving(true);
      const result = editingId
        ? await store.update(editingId, draft)
        : await store.add(draft);
      setSaving(false);
      if (!mountedRef.current) return;
      if (result.status !== 'ok') {
        setError(errorText(result.code, t));
        return;
      }
      resetForm();
      await refresh();
    }, [saving, store, draft, editingId, t, refresh, resetForm]);

    const handleEdit = React.useCallback((item) => {
      setEditingId(item.id);
      setDraft(item.text);
      setFormOpen(true);
      setError(null);
    }, []);

    const handleDelete = React.useCallback(async (id) => {
      if (deleting) return;
      setDeleting(true);
      const result = await store.remove(id);
      setDeleting(false);
      if (!mountedRef.current) return;
      if (result.status !== 'ok') {
        setError(errorText(result.code, t));
        return;
      }
      setConfirmId(null);
      setError(null);
      await refresh();
    }, [deleting, store, t, refresh]);

    const applyOrder = React.useCallback(async (orderedIds) => {
      if (reordering) return;
      setReordering(true);
      const result = await store.reorder(orderedIds);
      setReordering(false);
      if (!mountedRef.current) return;
      if (result.status !== 'ok') {
        setError(errorText(result.code, t));
        await refresh();
        return;
      }
      setError(null);
      await refresh();
    }, [reordering, store, t, refresh]);

    const moveItem = React.useCallback((fromIndex, delta) => {
      const toIndex = fromIndex + delta;
      if (fromIndex < 0 || toIndex < 0 || toIndex >= items.length) return;
      const next = items.slice();
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      applyOrder(next.map(item => item.id));
    }, [items, applyOrder]);

    const findDropTarget = React.useCallback((event) => {
      const row = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('li.ps-row') : null;
      if (!row) return { id: null, before: false };
      const rect = row.getBoundingClientRect();
      return { id: row.getAttribute('data-id'), before: event.clientY < rect.top + rect.height / 2 };
    }, []);

    const onListDragOver = React.useCallback((event) => {
      if (!dragRef.current) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const target = findDropTarget(event);
      setDropTarget(prev => prev && prev.id === target.id && prev.before === target.before ? prev : target);
    }, [findDropTarget]);

    const onListDrop = React.useCallback((event) => {
      const sourceId = dragRef.current || (event.dataTransfer && event.dataTransfer.getData('text/plain'));
      dragRef.current = null;
      setDragId(null);
      setDropTarget(null);
      if (!sourceId) return;
      event.preventDefault();
      const from = items.findIndex(item => item.id === sourceId);
      if (from === -1) return;
      const target = findDropTarget(event);
      let to = target.id === null
        ? items.length
        : items.findIndex(item => item.id === target.id);
      if (to === -1) return;
      if (target.id !== null && target.before === false) to += 1;
      if (from < to) to -= 1;
      if (from === to) return;
      const next = items.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      applyOrder(next.map(item => item.id));
    }, [items, findDropTarget, applyOrder]);

    const onTextareaKeyDown = React.useCallback((event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        handleSave();
      }
    }, [handleSave, saving]);

    const banner = error
      ? h('div', { className: 'ps-banner ps-error', role: 'alert' }, error)
      : (!editable && open
        ? h('div', { className: 'ps-banner', role: 'status' }, t('locked'))
        : (snapshot.error
          ? h('div', { className: 'ps-banner ps-error', role: 'alert' }, errorText(snapshot.error, t))
          : null));

    const body = open && position
      ? h('div', {
        className: 'ps-panel',
        id: dialogId,
        role: 'dialog',
        'aria-label': t('title'),
        tabIndex: -1,
        ref: panelRef,
        onKeyDown,
        style: { top: position.top, left: position.left, width: position.width, maxHeight: position.maxHeight },
      },
        h('div', { className: 'ps-head' },
          h('span', { className: 'ps-title' }, t('title')),
          h('span', { className: 'ps-count' }, t('count', { count: items.length })),
          h('div', { className: 'ps-head-spacer' }),
          h('button', {
            type: 'button', className: 'ps-icon-btn', 'aria-label': t('close'), title: t('close'),
            onClick: () => close(true),
          }, CloseIcon()),
        ),
        banner,
        h('div', { className: 'ps-list-wrap' },
          items.length === 0
            ? h('div', { className: 'ps-empty' }, t('empty'))
            : h('ul', {
              className: 'ps-list', onDragOver: onListDragOver, onDrop: onListDrop,
            }, items.map((item, index) => {
              const label = previewLabel(item.text, 80);
              const tooltip = item.text.length > 500 ? item.text.slice(0, 500) + '…' : item.text;
              const numbered = index < 9;
              const rowClass = [
                'ps-row',
                dragId === item.id ? 'ps-dragging' : '',
                dropTarget && dropTarget.id === item.id
                  ? (dropTarget.before ? 'ps-drop-before' : 'ps-drop-after') : '',
              ].filter(Boolean).join(' ');
              return h('li', { key: item.id, className: rowClass, 'data-id': item.id },
                h('span', {
                  className: 'ps-grip', draggable: true,
                  title: t('dragHint'), 'aria-label': t('dragHint'),
                  onDragStart: (event) => {
                    dragRef.current = item.id;
                    setDragId(item.id);
                    if (event.dataTransfer) {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', item.id);
                    }
                  },
                  onDragEnd: () => {
                    dragRef.current = null;
                    setDragId(null);
                    setDropTarget(null);
                  },
                }, GripIcon()),
                h('span', {
                  className: numbered ? 'ps-num' : 'ps-num ps-num-none',
                  'aria-hidden': true,
                }, numbered ? String(index + 1) : ''),
                h('button', {
                  type: 'button', className: 'ps-item', disabled: !editable,
                  title: numbered ? tooltip + ' [' + (index + 1) + ']' : tooltip,
                  'aria-label': (label ? label + ' — ' : '')
                    + (numbered ? t('shortcut', { n: index + 1 }) : t('insertHint')),
                  onClick: () => handleInsert(item),
                  onKeyDown: (event) => {
                    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
                    event.preventDefault();
                    event.stopPropagation();
                    moveItem(index, event.key === 'ArrowUp' ? -1 : 1);
                  },
                }, h('span', { className: 'ps-item-text' }, item.text)),
                confirmId === item.id
                  ? h('div', { className: 'ps-confirm' },
                    h('button', {
                      type: 'button', className: 'ps-btn ps-btn-danger', title: t('deleteHint'),
                      disabled: deleting,
                      onClick: () => handleDelete(item.id),
                    }, t('deleteConfirm')),
                    h('button', {
                      type: 'button', className: 'ps-btn',
                      onClick: () => setConfirmId(null),
                    }, t('cancel')),
                  )
                  : h(React.Fragment, null,
                    h('button', {
                      type: 'button', className: 'ps-edit',
                      'aria-label': label ? t('edit') + ': ' + label : t('edit'),
                      title: t('edit'), onClick: () => handleEdit(item),
                    }, PencilIcon()),
                    h('button', {
                      type: 'button', className: 'ps-delete',
                      'aria-label': label ? t('delete') + ': ' + label : t('delete'),
                      title: t('delete'), onClick: () => setConfirmId(item.id),
                    }, TrashIcon()),
                  ),
              );
            })),
        ),
        h('div', { className: 'ps-footer' },
          formOpen
            ? h('div', { className: 'ps-form', 'aria-label': editingId ? t('editTitle') : t('addTitle') },
              h('textarea', {
                ref: textareaRef, className: 'ps-textarea', value: draft,
                placeholder: t('placeholder'), 'aria-label': editingId ? t('editTitle') : t('addTitle'),
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: onTextareaKeyDown,
              }),
              h('div', { className: 'ps-form-row' },
                h('span', { className: 'ps-hint' }, '⌘/Ctrl + Enter'),
                h('button', { type: 'button', className: 'ps-btn', onClick: resetForm }, t('cancel')),
                h('button', {
                  type: 'button', className: 'ps-btn ps-btn-primary',
                  disabled: saving,
                  onClick: handleSave,
                }, editingId ? t('saveChanges') : t('save')),
              ),
            )
            : h('button', {
              type: 'button', className: 'ps-btn ps-add',
              disabled: Boolean(snapshot.error),
              onClick: () => {
                setEditingId(null); setDraft(''); setFormOpen(true); setError(null);
              },
            }, PlusIcon(), t('add')),
          items.length > 0 ? h('div', { className: 'ps-footnote' }, t('shortcutHint')) : null,
        ),
      )
      : null;

    const panel = Portal
      ? h(Portal, null, body)
      : (body ? root.document.body && createPortal(body, root.document.body) : null);

    return h('div', { className: 'ps-root' },
      h('button', {
        type: 'button',
        ref: triggerRef,
        className: open ? 'ps-trigger ps-open' : 'ps-trigger',
        title: items.length > 0 ? t('buttonCount', { count: items.length }) : t('button'),
        'aria-label': items.length > 0 ? t('buttonCount', { count: items.length }) : t('button'),
        'aria-haspopup': 'dialog',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': open ? dialogId : undefined,
        onClick: () => {
          if (open) close(false);
          else {
            setOpen(true);
            // Keep an in-progress add/edit form and draft across close/reopen.
            setConfirmId(null);
            setError(null);
          }
        },
      }, t('button')),
      panel,
    );
  }

  // ---------------------------------------------------------------------------
  // 9. Module registration
  //
  // CommonJS branch: exposes the pure helpers to `node --test`. The browser
  // never takes this path.
  // ---------------------------------------------------------------------------

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      createRemotePromptStore, migrateLegacyPrompts, parseLegacyRecord, remoteContribution,
      normalizeId, codePointLength, PREFIX, MIGRATED_KEY, MAX_ITEMS, MAX_LENGTH, VERSION, zh, en,
      getLastRemoteError() { return lastRemoteError; },
    };
  }

  // Browser branch: the module loader calls `factory(require)` lazily. React and
  // ReactDOM come from the shared browser module table (no duplicate React).
  if (root && root.__ModuleLoader__) {
    root.__ModuleLoader__.load({
      id: NS,
      factory(require) {
        const React = require('react');
        const { createPortal } = require('react-dom');
        // Keep the shared module-table instances available to the component.
        runtimeReact = React;
        runtimeCreatePortal = createPortal;
        h = React.createElement;

        return {
          inject: ['slots', 'locale', 'remote'],
          apply(ctx) {
            ctx.effect(() => {
              const disposeStyle = installStyles();
              const disposeSlot = ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
                name: 'conversation.input.left',
                id: NS,
                order: 10,
                locale: NS,
              }, PromptSlotButton));
              return () => { disposeSlot(); disposeStyle(); };
            }, NS + ': ui');
            ctx.effect(() => ctx.locale.register(NS, { zh, en }), NS + ': dictionaries');
            // Reading `ctx.remote.promptSlot` needs that namespace in the reader's own
            // `inject` (the mount owner does not declare it for callers). This plugin
            // both mounts and reads, so follow the official `mountAccess` shape: mount
            // from this plugin (which injects `remote`), then park a child plugin on
            // the namespace service to read it. Adding `remote.promptSlot` to this
            // plugin's own `inject` would deadlock, and so would mounting inside the
            // child: a parked child never runs `apply`, so it could never mount.
            let unmount = null;
            const mounting = Promise.resolve(ctx.remote.$mount(remoteContribution));
            activeRemotePromise = new Promise((resolve, reject) => {
              // A failed mount never wakes the reader, so surface it here instead of
              // leaving the popup on "connecting" without the `mount: ...` detail.
              mounting.then((dispose) => { unmount = dispose; }, reject);
              const reader = ctx.inject(['remote.promptSlot'], (remoteCtx) => {
                // The child is disposed before the namespace unmounts (see the disposer
                // below), so the namespace object captured here stays valid for callers.
                const remote = remoteCtx.remote.promptSlot;
                resolve(mounting.then(async () => {
                  try { await migrateLegacyPrompts(remote); } catch (_error) { /* retry on next load */ }
                  return remote;
                }));
              });
              ctx.effect(() => async () => {
                activeRemotePromise = null;
                await reader.dispose();
                // A dispose while the mount is still in flight must still unmount it;
                // a failed mount rolled itself back and has nothing to release.
                if (unmount) await unmount();
                else await mounting.then((dispose) => dispose(), () => {});
              }, NS + ': remote');
            });
          },
        };
      },
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
