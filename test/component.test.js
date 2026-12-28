import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Renders the `PromptSlotButton` component outside a browser. client.js is a
// classic script loaded through __ModuleLoader__, so this drives that path with
// a small stateful React stub: hooks work, effects are collected and run by
// hand, and DOM nodes are plain objects. It checks component wiring (open
// state, banners, list rows, insert-and-close), not layout or real DOM behaviour.

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

/** Plain-object stand-in for a mounted DOM node. */
function fakeNode(rect = {}) {
  return {
    getBoundingClientRect: () => ({ top: 600, bottom: 628, left: 100, right: 146, width: 46, height: 28, ...rect }),
    offsetHeight: 200,
    focus() {},
    contains: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

function createHarness() {
  const state = { values: [], cursor: 0, effects: [] };
  const React = {
    createElement: (type, props, ...kids) => ({ type, props: props || {}, kids }),
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    useRef: (initial) => ({ current: initial === null ? fakeNode() : initial }),
    useState(initial) {
      const index = state.cursor++;
      if (!(index in state.values)) state.values[index] = initial;
      return [state.values[index], (next) => {
        state.values[index] = typeof next === 'function' ? next(state.values[index]) : next;
      }];
    },
    useId: () => 'dialog-id',
    useLayoutEffect: (fn) => state.effects.push(fn),
    useEffect: (fn) => state.effects.push(fn),
  };

  const window = {
    __ModuleLoader__: { load(module) { window.registered = module; } },
    document: {
      getElementById: () => null,
      createElement: () => ({ textContent: '', remove() {} }),
      head: { appendChild() {} },
      addEventListener() {},
      removeEventListener() {},
      body: null,
      activeElement: null,
    },
    localStorage: null,
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1200,
    innerHeight: 800,
    console,
  };
  const sandbox = { window, module: { exports: {} }, console };
  vm.runInNewContext(source, sandbox);
  const plugin = window.registered.factory((name) => {
    if (name === 'react') return React;
    if (name === 'react-dom') return { createPortal: () => null };
    throw new Error(`unexpected module: ${name}`);
  });

  let Component;
  plugin.apply({
    effect: (fn) => fn(),
    slots: {
      inject: (_name, register) => register(),
      register: (_options, component) => { Component = component; return () => {}; },
    },
    locale: { register() {} },
    remote: { $mount: () => Promise.resolve(() => {}) },
    inject: (_deps, callback) => ({ dispose: async () => {} }),
  });

  const t = (key, params) => key + (params ? `(${JSON.stringify(params)})` : '');
  const render = (overrides = {}) => {
    state.effects = [];
    const build = () => {
      // Hooks are indexed by call order, so every build must restart the
      // cursor. Otherwise a later build allocates a fresh set of slots and the
      // setters captured in the previous tree write to cells nobody reads.
      state.cursor = 0;
      return Component({
        t,
        sessionId: 'session-1',
        useInput: (select) => select({ phase: 'idle' }),
        inputActions: { captureInsertion: () => ({}), insertText: () => true, focus() {} },
        useDocumentPortal: () => 'PORTAL',
        ...overrides,
      });
    };
    // Build, run the collected effects, build again: effects mutate state (e.g.
    // updatePosition writes `position`) and only a later build reflects that.
    let tree = build();
    for (let pass = 0; pass < 2; pass += 1) {
      for (const effect of state.effects.splice(0)) {
        const dispose = effect();
        if (typeof dispose === 'function') dispose();
      }
      tree = build();
    }
    return tree;
  };
  return { render, state, Component };
}

/** Every element in the tree that carries the given class. */
function elementsWithClass(tree, className) {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.props) {
      const classes = typeof node.props.className === 'string' ? node.props.className.split(' ') : [];
      if (classes.includes(className)) found.push(node);
    }
    (node.kids || []).flat(Infinity).forEach(walk);
  };
  walk(tree);
  return found;
}

/** Every element in the tree with the given ARIA role, with its text child. */
function banners(tree, role) {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.props && node.props.role === role) found.push(String(node.kids.flat(Infinity)[0]));
    (node.kids || []).flat(Infinity).forEach(walk);
  };
  walk(tree);
  return found;
}

/**
 * Open the panel by clicking the trigger.
 *
 * Mounting takes two renders: the layout effect only calls `updatePosition`
 * once `open` is true, and the panel renders on the build after `position` is
 * set. A single render after the click therefore still shows no panel.
 */
function openPanel(harness) {
  const closed = harness.render();
  elementsWithClass(closed, 'ps-trigger')[0].props.onClick();
  harness.render();
  return harness.render();
}

test('the plugin registers its slot component and dictionary', () => {
  const Component = createHarness().Component;
  assert.equal(typeof Component, 'function');
});

test('the trigger starts closed and reports its state to assistive tech', () => {
  const tree = createHarness().render();
  const [trigger] = elementsWithClass(tree, 'ps-trigger');
  assert.ok(trigger, 'trigger button is rendered');
  assert.equal(trigger.props['aria-expanded'], 'false');
  assert.equal(trigger.props['aria-haspopup'], 'dialog');
  assert.equal(elementsWithClass(tree, 'ps-panel').length, 0, 'panel is not rendered while closed');
});

test('clicking the trigger opens the panel in its empty state with no banner', () => {
  const tree = openPanel(createHarness());
  assert.equal(elementsWithClass(tree, 'ps-panel').length, 1, 'panel is rendered');
  assert.equal(elementsWithClass(tree, 'ps-empty').length, 1, 'empty state is shown');
  assert.deepEqual(banners(tree, 'alert'), []);
  assert.deepEqual(banners(tree, 'status'), []);
});

test('a failed refresh shows the remote error as an alert', () => {
  const harness = createHarness();
  openPanel(harness);
  // The first hook state is the library snapshot; force a remote failure.
  harness.state.values[0] = { items: [], error: 'remote-unavailable' };
  const tree = harness.render();
  assert.deepEqual(banners(tree, 'alert'), ['errRemote']);
});

test('a busy composer shows the locked banner and disables insertion', () => {
  const harness = createHarness();
  openPanel(harness);
  harness.state.values[0] = {
    items: [{ id: 'a', text: 'p1', createdAt: 1, order: 0 }],
    error: null,
  };
  const tree = harness.render({ useInput: (select) => select({ phase: 'sending' }) });
  assert.deepEqual(banners(tree, 'status'), ['locked']);
  const [item] = elementsWithClass(tree, 'ps-item');
  assert.equal(item.props.disabled, true);
});

test('saved prompts render as numbered rows and inserting one closes the panel', () => {
  const harness = createHarness();
  openPanel(harness);
  harness.state.values[0] = {
    items: [
      { id: 'a', text: 'p1', createdAt: 1, order: 0 },
      { id: 'b', text: 'p2', createdAt: 2, order: 1 },
    ],
    error: null,
  };
  const tree = harness.render();
  assert.equal(elementsWithClass(tree, 'ps-row').length, 2);
  assert.equal(elementsWithClass(tree, 'ps-num').length, 2);

  const inserted = [];
  const afterClick = harness.render({
    inputActions: { captureInsertion: () => ({}), insertText: (text) => { inserted.push(text); return true; }, focus() {} },
  });
  elementsWithClass(afterClick, 'ps-item')[1].props.onClick();
  assert.deepEqual(inserted, ['p2'], 'the clicked prompt is inserted');
  assert.equal(elementsWithClass(harness.render(), 'ps-panel').length, 0, 'panel closes after insert');
});

test('the delete button asks for confirmation before deleting', () => {
  const harness = createHarness();
  openPanel(harness);
  harness.state.values[0] = { items: [{ id: 'a', text: 'p1', createdAt: 1, order: 0 }], error: null };
  const tree = harness.render();
  const [deleteButton] = elementsWithClass(tree, 'ps-delete');
  deleteButton.props.onClick();
  const confirming = harness.render();
  assert.equal(elementsWithClass(confirming, 'ps-confirm').length, 1, 'confirmation row replaces the button');
});

test('clicking edit opens the form prefilled with the prompt text', () => {
  const harness = createHarness();
  openPanel(harness);
  harness.state.values[0] = { items: [{ id: 'a', text: 'p1', createdAt: 1, order: 0 }], error: null };
  let tree = harness.render();

  const edit = elementsWithClass(tree, 'ps-edit');
  assert.equal(edit.length, 1, 'an edit button is rendered for each row');
  edit[0].props.onClick();

  tree = harness.render();
  const textareas = elementsWithClass(tree, 'ps-textarea');
  assert.equal(textareas.length, 1, 'the edit form opens');
  assert.equal(textareas[0].props.value, 'p1', 'textarea is prefilled with the prompt text');
  assert.equal(textareas[0].props['aria-label'], 'editTitle');
});

test('closing the panel keeps an in-progress draft and reopening restores the form', () => {
  const harness = createHarness();
  openPanel(harness);

  // Open the add form and type a draft.
  let tree = harness.render();
  elementsWithClass(tree, 'ps-add')[0].props.onClick();
  tree = harness.render();
  const input = elementsWithClass(tree, 'ps-textarea')[0];
  input.props.onChange({ target: { value: 'work in progress' } });
  tree = harness.render();
  assert.equal(elementsWithClass(tree, 'ps-textarea')[0].props.value, 'work in progress');

  // Close via the trigger while the panel is open (close(false)).
  elementsWithClass(tree, 'ps-trigger')[0].props.onClick();
  harness.render();

  // Reopen: the form and draft must survive (open no longer resets formOpen).
  const closed = harness.render();
  elementsWithClass(closed, 'ps-trigger')[0].props.onClick();
  harness.render();
  const reopened = harness.render();

  const textareas = elementsWithClass(reopened, 'ps-textarea');
  assert.equal(textareas.length, 1, 'the form stays open after close/reopen');
  assert.equal(textareas[0].props.value, 'work in progress', 'the draft is preserved');
});
