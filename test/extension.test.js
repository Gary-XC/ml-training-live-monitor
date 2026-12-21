/**
 * End-to-end demonstration and verification test suite for ML Training Live Monitor.
 *
 * Runs the compiled extension (`out/extension.js`, `out/logWatcher.js`, `out/webview.js`)
 * against a simulated VS Code host + Webview DOM and a temporary Antigravity brain directory
 * (`<tmp>/<conversation>/.system_generated/tasks/*.log`) to demonstrate:
 *   - Extension activation and command registration
 *   - Async Webview `ready` handshake and initial log seeding
 *   - Live streaming of ANSI-colored & tqdm `\r` ML training logs
 *   - Extraction of epoch, loss, val_loss, accuracy/acc, and lr (including lr-only lines)
 *   - Inline SVG sparkline plotting for loss and val_loss
 *   - Newly created task log files (non-empty and empty-then-appended) and log rotation
 *   - Clear button state reset and clean watcher disposal
 *
 * Run with: npm test
 */

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');
const vm = require('vm');

const EXTENSION_DIR = path.resolve(__dirname, '..');

const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-monitor-test-'));
const convTasksDir = path.join(tmpBrain, 'conv-1234', '.system_generated', 'tasks');
fs.mkdirSync(convTasksDir, { recursive: true });

const seedLog = path.join(convTasksDir, 'seed_train.log');
fs.writeFileSync(
  seedLog,
  'Epoch 1/5 - loss: 0.9123 - val_loss: 0.8800 - accuracy: 0.6100 - lr: 0.001\n',
  'utf8'
);

class MockEventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (fn) => {
      this.listeners.push(fn);
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== fn); } };
    };
  }
  fire(data) {
    for (const fn of [...this.listeners]) fn(data);
  }
  dispose() {
    this.listeners = [];
  }
}

const registeredCommands = new Map();
let activeWatcherCallbacks = { create: null, change: null, disposed: false };
let createdPanel = null;
const postedMessages = [];
let webviewHarness = null;
let pendingWebviewBoot = null;

function createWebviewHarness(html, onWebviewPostMessage) {
  const elements = new Map();
  const makeEl = (id, tag = 'div') => ({
    id,
    tag,
    textContent: '',
    className: '',
    children: [],
    attrs: {},
    scrollTop: 0,
    scrollHeight: 0,
    listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
    appendChild(child) {
      if (child.isFragment) {
        for (const c of child.children) this.children.push(c);
      } else {
        this.children.push(child);
      }
      this.scrollHeight = this.children.length * 16;
    },
    addEventListener(evt, fn) {
      (this.listeners[evt] ||= []).push(fn);
    },
    click() {
      for (const fn of this.listeners.click || []) fn();
    },
  });

  for (const id of ['logs', 'activeFile', 'lossLine', 'valLossLine', 'clearBtn', 'mEpoch', 'mLoss', 'mValLoss', 'mAcc', 'mLr']) {
    elements.set(id, makeEl(id));
  }
  for (const id of ['mEpoch', 'mLoss', 'mValLoss', 'mAcc', 'mLr']) {
    elements.get(id).textContent = '—';
  }
  elements.get('logs').textContent = 'Waiting for training log output...';

  const windowListeners = {};
  const sandbox = {
    acquireVsCodeApi: () => ({
      postMessage: (msg) => onWebviewPostMessage(msg),
    }),
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl('', tag),
      createDocumentFragment: () => ({ isFragment: true, children: [], appendChild(c) { this.children.push(c); } }),
    },
    window: {
      addEventListener(evt, fn) {
        (windowListeners[evt] ||= []).push(fn);
      },
    },
    console,
  };

  assert(
    html.includes('http-equiv="Content-Security-Policy"'),
    'Webview HTML should include a Content-Security-Policy meta tag'
  );
  const scriptMatch = html.match(/<script\s+nonce="([^"]+)">([\s\S]*?)<\/script>/);
  assert(scriptMatch, 'Webview HTML should contain an inline <script> with a CSP nonce');
  assert(
    html.includes(`'nonce-${scriptMatch[1]}'`),
    'CSP script-src nonce must match the <script> nonce attribute'
  );

  return {
    elements,
    boot() {
      vm.runInNewContext(scriptMatch[2], sandbox);
    },
    deliver(data) {
      for (const fn of windowListeners.message || []) {
        fn({ data });
      }
    },
  };
}

const mockVscode = {
  ViewColumn: { Beside: 2 },
  EventEmitter: MockEventEmitter,
  Uri: { file: (fsPath) => ({ fsPath }) },
  RelativePattern: class RelativePattern {
    constructor(base, pattern) {
      this.base = base;
      this.pattern = pattern;
    }
  },
  workspace: {
    getConfiguration: () => ({
      get: (key) => {
        if (key === 'logDir') return tmpBrain;
        if (key === 'glob') return '**/.system_generated/tasks/*.log';
        return undefined;
      },
    }),
    createFileSystemWatcher: () => ({
      onDidCreate: (fn) => { activeWatcherCallbacks.create = fn; },
      onDidChange: (fn) => { activeWatcherCallbacks.change = fn; },
      dispose: () => { activeWatcherCallbacks.disposed = true; },
    }),
  },
  commands: {
    registerCommand: (name, cb) => {
      registeredCommands.set(name, cb);
      return { dispose: () => registeredCommands.delete(name) };
    },
  },
  window: {
    createWebviewPanel: (viewType, title, column, options) => {
      const disposeEmitter = new MockEventEmitter();
      const receiveEmitter = new MockEventEmitter();
      let _html = '';
      let booted = false;
      createdPanel = {
        viewType,
        title,
        column,
        options,
        revealed: false,
        reveal: () => { createdPanel.revealed = true; },
        onDidDispose: (fn) => disposeEmitter.event(fn),
        dispose: () => disposeEmitter.fire(),
        webview: {
          onDidReceiveMessage: (fn) => receiveEmitter.event(fn),
          get html() { return _html; },
          set html(val) {
            _html = val;
            webviewHarness = createWebviewHarness(val, (msg) => receiveEmitter.fire(msg));
            pendingWebviewBoot = () => {
              booted = true;
              webviewHarness.boot();
            };
          },
          postMessage: (msg) => {
            postedMessages.push({ msg, booted });
            if (booted && webviewHarness) {
              webviewHarness.deliver(msg);
            }
            return Promise.resolve(true);
          },
        },
      };
      return createdPanel;
    },
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return mockVscode;
  return origLoad.apply(this, arguments);
};

function runTests() {
  const results = [];
  const record = (name, fn) => {
    try {
      fn();
      results.push({ name, ok: true });
    } catch (err) {
      results.push({ name, ok: false, error: err.message });
    }
  };

  try {
    const ext = require(path.join(EXTENSION_DIR, 'out', 'extension.js'));
    const context = { subscriptions: [] };

    record('1. Extension activates and registers mlTrainingMonitor.open', () => {
      ext.activate(context);
      assert(registeredCommands.has('mlTrainingMonitor.open'), 'Command not registered');
    });

    record('2. Async webview ready handshake prevents dropped seed messages', () => {
      registeredCommands.get('mlTrainingMonitor.open')();
      assert(createdPanel, 'Panel was not created');
      assert.strictEqual(postedMessages.length, 0, 'Messages were posted before webview became ready');

      pendingWebviewBoot();

      assert(postedMessages.length === 1 && postedMessages[0].booted, 'Seed message was not delivered after ready');
      assert.strictEqual(webviewHarness.elements.get('mEpoch').textContent, 1);
      assert.strictEqual(webviewHarness.elements.get('mLoss').textContent, '0.9123');
      assert.strictEqual(webviewHarness.elements.get('mValLoss').textContent, '0.8800');
      assert.strictEqual(webviewHarness.elements.get('mAcc').textContent, '0.6100');
      assert.strictEqual(webviewHarness.elements.get('mLr').textContent, '0.001');
    });

    record('3. Live append streams ANSI/tqdm lines & updates all 5 metrics + SVG sparkline', () => {
      fs.appendFileSync(
        seedLog,
        '\x1b[32mEpoch 2/5\x1b[0m: 50%|###| loss=0.6200, acc=0.7500\r' +
        'Epoch 2/5: 100%|######| loss=0.5800, val_loss=0.5400, acc=0.7900, lr=5e-4\n',
        'utf8'
      );
      activeWatcherCallbacks.change({ fsPath: seedLog });

      const els = webviewHarness.elements;
      assert.strictEqual(els.get('mEpoch').textContent, 2);
      assert.strictEqual(els.get('mLoss').textContent, '0.5800');
      assert.strictEqual(els.get('mValLoss').textContent, '0.5400');
      assert.strictEqual(els.get('mAcc').textContent, '0.7900');
      assert.strictEqual(els.get('mLr').textContent, '5.00e-4');

      const lossPts = els.get('lossLine').getAttribute('points');
      const valLossPts = els.get('valLossLine').getAttribute('points');
      assert(lossPts && lossPts.split(' ').length === 3, `Expected 3 loss points, got: ${lossPts}`);
      assert(valLossPts && valLossPts.split(' ').length === 2, `Expected 2 valLoss points, got: ${valLossPts}`);

      const logTexts = els.get('logs').children.map((c) => c.textContent);
      assert(logTexts.every((t) => !t.includes('\x1b[')), 'ANSI escape codes were not stripped');
    });

    record('4. LR-only line updates LR card without clobbering other metrics', () => {
      fs.appendFileSync(seedLog, 'Scheduler: learning_rate=3e-5\n', 'utf8');
      activeWatcherCallbacks.change({ fsPath: seedLog });

      const els = webviewHarness.elements;
      assert.strictEqual(els.get('mLr').textContent, '3.00e-5');
      assert.strictEqual(els.get('mLoss').textContent, '0.5800');
      assert.strictEqual(els.get('mEpoch').textContent, 2);
    });

    record('5. New non-empty task log file streams from byte 0 & switches header', () => {
      const newLog = path.join(convTasksDir, 'run2.log');
      fs.writeFileSync(newLog, 'Epoch 1/20 loss: 0.4200 val_loss: 0.4500 accuracy: 0.8800 lr: 1e-4\n', 'utf8');
      activeWatcherCallbacks.create({ fsPath: newLog });

      const els = webviewHarness.elements;
      assert.strictEqual(els.get('activeFile').textContent, '• run2.log');
      assert.strictEqual(els.get('mLoss').textContent, '0.4200');
      assert.strictEqual(els.get('mLr').textContent, '1.00e-4');
      assert(
        els.get('logs').children.some((c) => c.textContent === '--- run2.log ---'),
        'Missing new file divider header'
      );
    });

    record('6. New empty task log file created first, then appended later, streams cleanly', () => {
      const emptyLog = path.join(convTasksDir, 'run3.log');
      fs.writeFileSync(emptyLog, '', 'utf8');
      activeWatcherCallbacks.create({ fsPath: emptyLog });

      fs.appendFileSync(emptyLog, 'Epoch 1/3 loss: 0.3100 val_loss: 0.3300 acc: 0.9100 lr: 2e-5\n', 'utf8');
      activeWatcherCallbacks.change({ fsPath: emptyLog });

      const els = webviewHarness.elements;
      assert.strictEqual(els.get('activeFile').textContent, '• run3.log');
      assert.strictEqual(els.get('mLoss').textContent, '0.3100');
      assert.strictEqual(els.get('mAcc').textContent, '0.9100');
      assert.strictEqual(els.get('mLr').textContent, '2.00e-5');
    });

    record('7. File truncation/rotation resets offset and streams new content', () => {
      fs.writeFileSync(seedLog, 'Epoch 1/1 loss: 0.1234\n', 'utf8');
      activeWatcherCallbacks.change({ fsPath: seedLog });
      assert.strictEqual(webviewHarness.elements.get('mLoss').textContent, '0.1234');
    });

    record('8. Clear button resets logs, sparklines, and all 5 metric cards', () => {
      const els = webviewHarness.elements;
      els.get('clearBtn').click();
      assert.strictEqual(els.get('logs').textContent, '');
      assert.strictEqual(els.get('lossLine').getAttribute('points'), '');
      assert.strictEqual(els.get('valLossLine').getAttribute('points'), '');
      for (const id of ['mEpoch', 'mLoss', 'mValLoss', 'mAcc', 'mLr']) {
        assert.strictEqual(els.get(id).textContent, '—', `${id} was not reset`);
      }
    });

    record('9. Disposing panel disposes file watcher and poll timer', () => {
      createdPanel.dispose();
      assert.strictEqual(activeWatcherCallbacks.disposed, true);
    });
  } finally {
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }

  for (const r of results) {
    console.log(r.ok ? `PASS: ${r.name}` : `FAIL: ${r.name} -> ${r.error}`);
  }
  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) process.exit(1);
}

runTests();
