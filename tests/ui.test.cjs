const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const pluginDirectory = path.join(__dirname, '..', 'plugin');
const html = readFileSync(path.join(pluginDirectory, 'index.html'), 'utf8');
const stylesheetHref = html.match(/<link\s+rel="stylesheet"\s+href="([^"]+)">/)?.[1];
const scriptSource = html.match(/<script src="([^"]+)"><\/script>\s*<\/body>/)?.[1];
const pluginScript = readFileSync(path.join(pluginDirectory, 'plugin.js'), 'utf8');
const scopeHtml = html.match(/<select id="scope">([\s\S]*?)<\/select>/)[1];
const defaultScope = scopeHtml.match(/<option value="([^"]+)" selected>/)[1];
let nextFixtureId = 0;

test('HTML and manifest resolve shipped UI and icon assets at the root and under a static subpath', () => {
  assert.ok(stylesheetHref, 'Expected an external stylesheet link in the document head');
  assert.ok(scriptSource, 'Expected a classic external script at the end of the body');
  const css = readFileSync(path.join(pluginDirectory, stylesheetHref), 'utf8');
  assert.ok(css.trim().length > 0, 'Expected non-empty UI stylesheet');
  const manifest = JSON.parse(readFileSync(path.join(pluginDirectory, 'manifest.json'), 'utf8'));
  assert.equal(manifest.code, 'plugin.js');
  assert.equal(manifest.icon, 'icon.png');
  assert.ok(readFileSync(path.join(pluginDirectory, manifest.icon)).length > 0);
  for (const directory of ['/', '/penpot-localization-plugin/plugin/']) {
    const manifestUrl = new URL(`${directory}manifest.json`, 'https://example.test');
    assert.equal(new URL(manifest.code, manifestUrl).href,
      `https://example.test${directory}plugin.js`);
    assert.equal(new URL(manifest.icon, manifestUrl).href,
      `https://example.test${directory}icon.png`);
    const htmlUrl = new URL(`${directory}index.html`, 'https://example.test');
    assert.equal(new URL(stylesheetHref, htmlUrl).href,
      `https://example.test${directory}ui.css`);
    assert.equal(new URL(scriptSource, htmlUrl).href,
      `https://example.test${directory}ui.js`);
  }
});

async function ui(data, options = {}) {
  const elements = new Map();
  for (const id of ['language', 'scope', 'status', 'translation-file', 'choose-file', 'source',
    'apply', 'restore', 'forget', 'forget-all', 'remember-status', 'switch-direction',
    'target-direction', 'direction-choice', 'direction-status']) {
    const classes = new Set();
    elements.set(id, { value: id === 'scope' ? defaultScope : '', disabled: false,
      hidden: new RegExp(`<[^>]+id="${id}"[^>]*\\bhidden\\b`).test(html),
      clicks: 0, click() { this.clicks++; },
      textContent: id === 'source' ? 'Source: no file selected'
        : id === 'choose-file' ? 'Choose JSON file…' : '', files: [], children: [], replaceChildren(...options) { this.children = options; },
      classList: {
        toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
        contains(name) { return classes.has(name); }
      }, listeners: {},
      addEventListener(name, fn) { this.listeners[name] = fn; } });
  }
  const fileInput = elements.get('translation-file');
  let fileValue = '';
  Object.defineProperty(fileInput, 'value', {
    get() { return fileValue; },
    set(value) {
      fileValue = value;
      if (value === '') this.files = [];
    }
  });
  const messages = [];
  const storageRequests = [];
  const contextRequests = [];
  const recoveryRequests = [];
  const postedMessages = [];
  const parentOrigin = options.parentOrigin !== undefined ? options.parentOrigin : 'https://design.penpot.app';
  let receive;
  const parent = { postMessage(msg, targetOrigin) {
    const message = JSON.parse(JSON.stringify(msg));
    postedMessages.push({ message, targetOrigin });
    if (['apply-language', 'restore-localization', 'switch-direction'].includes(message.type)) {
      if (options.failApplySend) throw new Error('Cannot post message');
      messages.push(message);
    }
    else if (message.type === 'design-context-request') {
      if (options.failContextSend) throw new Error('Cannot post message');
      contextRequests.push(message);
    }
    else if (message.type === 'recovery-status-request') recoveryRequests.push(message);
    else {
      if (options.failStorageSend === message.action) throw new Error('SANITIZED transport details');
      storageRequests.push(message);
    }
    receive(message);
  } };
  const events = {};
  const storage = options.storage || new Map();
  const normalizedPages = new WeakSet();
  function normalizePage(candidate) {
    if (!candidate || typeof candidate !== 'object') return candidate;
    if (!candidate.id) candidate.id = `page-${++nextFixtureId}`;
    if (normalizedPages.has(candidate)) return candidate;
    normalizedPages.add(candidate);
    if (!candidate.getPluginData) {
      const pageData = new Map();
      candidate.getPluginData = key => pageData.get(key) || '';
      candidate.setPluginData = (key, value) => pageData.set(key, value);
    }
    let knownLayers = [];
    const findShapes = candidate.findShapes.bind(candidate);
    candidate.findShapes = criteria => {
      knownLayers = findShapes(criteria);
      if (Array.isArray(knownLayers)) {
        for (const layer of knownLayers) {
          if (!layer.id) layer.id = `shape-${++nextFixtureId}`;
        }
      }
      return knownLayers;
    };
    if (!candidate.getShapeById) {
      candidate.getShapeById = id => knownLayers.find(layer => layer.id === id) || null;
    }
    return candidate;
  }
  function normalizeFile(candidate) {
    if (!candidate || typeof candidate !== 'object') return candidate;
    if (Array.isArray(candidate.pages)) candidate.pages = candidate.pages.map(normalizePage);
    return candidate;
  }
  let currentPage = normalizePage(options.currentPage || { findShapes: () => [] });
  let currentFile = normalizeFile({ id: options.fileId || 'file-a',
    pages: options.pages === undefined ? [currentPage] : options.pages });
  const historyEvents = [];
  const penpotEvents = {};
  let openedUrl = null;
  const penpot = {
    ...(options.theme !== undefined ? { theme: options.theme } : {}),
    on(type, callback) { penpotEvents[type] = callback; },
    async openPage(id) { this.currentPage = this.currentFile.pages.find(page => page.id === id); },
    history: {
      undoBlockBegin() { const id = Symbol('history'); historyEvents.push(['begin', id]); return id; },
      undoBlockFinish(id) { historyEvents.push(['finish', id]); }
    },
    localStorage: options.localStorage || {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
      getKeys: () => Array.from(storage.keys())
    },
    ui: { open(title, url) { openedUrl = url; }, onMessage(fn) { receive = fn; }, sendMessage(data) {
      if (options.holdReplies && data.type === 'saved-import-result') options.holdReplies.push(data);
      else if (options.holdDirectionReplies && data.type === 'direction-result') options.holdDirectionReplies.push(data);
      else if (options.holdApplyReplies && data.type === 'localization-result') options.holdApplyReplies.push(data);
      else if (options.holdRestoreReplies && data.type === 'restore-result') options.holdRestoreReplies.push(data);
      else if (options.holdContextReplies && data.type === 'design-context-result') options.holdContextReplies.push(data);
      else if (options.holdRecoveryReplies && data.type === 'recovery-status-result') options.holdRecoveryReplies.push(data);
      else queueMicrotask(() => events.message({ source: parent, origin: parentOrigin, data: JSON.parse(JSON.stringify(data)) }));
    } }
  };
  Object.defineProperties(penpot, {
    currentPage: {
      get() { return normalizePage(currentPage); },
      set(value) { currentPage = normalizePage(value); penpotEvents.pagechange?.(currentPage); }
    },
    currentFile: {
      get() { return normalizeFile(currentFile); },
      set(value) { currentFile = normalizeFile(value); }
    }
  });
  vm.runInNewContext(pluginScript, {
    penpot, TextEncoder,
    setTimeout: options.setTimeout || setTimeout,
    clearTimeout: options.clearTimeout || clearTimeout,
    console: { error() {} }
  });
  const document = {
    activeElement: null,
    documentElement: { dataset: {} },
    getElementById: id => elements.get(id)
  };
  for (const [id, element] of elements.entries()) {
    let disabled = element.disabled;
    let hidden = element.hidden;
    const isFocusable = () => !disabled && !hidden
      && (id !== 'target-direction' || !elements.get('direction-choice').hidden);
    Object.defineProperties(element, {
      disabled: {
        enumerable: true,
        get() { return disabled; },
        set(value) {
          disabled = Boolean(value);
          if (disabled && document.activeElement === element) document.activeElement = null;
        }
      },
      hidden: {
        enumerable: true,
        get() { return hidden; },
        set(value) {
          hidden = Boolean(value);
          if (hidden && document.activeElement === element) document.activeElement = null;
          if (hidden && id === 'direction-choice'
              && document.activeElement === elements.get('target-direction')) {
            document.activeElement = null;
          }
        }
      }
    });
    element.focus = () => {
      if (!isFocusable()) return;
      document.activeElement = element;
    };
  }
  const locationSearch = options.locationSearch !== undefined
    ? options.locationSearch
    : (typeof openedUrl === 'string' ? new URL(openedUrl, 'https://plugin.test/').search : '');
  const windowObject = {
    parent,
    location: { search: locationSearch },
    addEventListener: (name, fn) => { events[name] = fn; }
  };
  if (options.standalone) {
    windowObject.parent = windowObject;
    windowObject.postMessage = parent.postMessage;
  }
  const defaultUiSetTimeout = (fn, delay) => {
    const timer = setTimeout(fn, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return timer;
  };
  const context = vm.createContext({
    document,
    parent: windowObject.parent,
    window: windowObject,
    URL,
    URLSearchParams,
    Option: function(text, value) { this.text = text; this.value = value; this.disabled = false; },
    TextEncoder: options.uiTextEncoder || TextEncoder,
    TextDecoder: options.uiTextDecoder || TextDecoder,
    setTimeout: options.uiSetTimeout || defaultUiSetTimeout,
    clearTimeout: options.uiClearTimeout || clearTimeout,
    fetch: () => { throw new Error("Unexpected network request"); }
  });
  if (options.beforeUiRun) options.beforeUiRun(context);
  const scriptPath = path.join(pluginDirectory, scriptSource);
  vm.runInContext(readFileSync(scriptPath, 'utf8'), context, { filename: scriptPath });
  await new Promise(resolve => setImmediate(resolve));
  const app = { elements, events, parent: windowObject.parent, window: windowObject,
    parentOrigin, postedMessages, messages, storageRequests, contextRequests,
    recoveryRequests, storage, openedUrl,
    penpot, penpotEvents, document, historyEvents };
  if (data !== undefined) await importFile(app, JSON.stringify(data));
  return app;
}

const dictionary = { EN: {}, ES: {}, FR: {}, ZH: {} };
test('loaded dictionary enables selection and sends selected scope and language', async () => {
  assert.ok(html.indexOf('id="language"') < html.indexOf('id="apply"'));
  const app = await ui(dictionary);
  const select = app.elements.get('language');
  assert.equal(select.disabled, false);
  select.value = 'ES';
  select.listeners.change();
  assert.equal(app.messages.length, 1);
  assert.deepEqual(app.messages[0], {
    type: 'apply-language', requestId: 1, fileId: 'file-a', language: 'ES', scope: 'page',
    translations: dictionary
  });
});

test('startup and canceled first import keep language disabled without loading defaults', async () => {
  const app = await ui();
  assert.equal(app.elements.get('language').disabled, true);
  assert.equal(app.elements.get('translation-file').disabled, false);
  assert.equal(app.elements.get('source').textContent, 'Source: no file selected');
  assert.doesNotMatch(html, /id="reload"|Use bundled translations|fetch\(/);
  await app.elements.get('translation-file').listeners.change();
  app.elements.get('language').value = 'ES';
  app.elements.get('language').listeners.change();
  assert.equal(app.messages.length, 0);
  await importFile(app, '{"EN":[]}');
  assert.equal(app.elements.get('language').disabled, true);
  assert.match(app.elements.get('status').textContent, /Cannot import translations/);
  assert.equal(app.elements.get('source').textContent, 'Source: no file selected');
});

test('status ignores foreign windows and displays parent warnings as text', async () => {
  const replies = [];
  const app = await ui(dictionary, { holdApplyReplies: replies });
  app.elements.get('language').value = 'ES';
  app.elements.get('language').listeners.change();
  const status = app.elements.get('status');
  const initial = status.textContent;
  const result = { type: 'localization-result', requestId: replies[0].requestId, ok: true, language: 'ES',
    changed: 1, pageCount: 1, alreadyCorrect: 0, tagged: 2,
    missing: ['<img src=x onerror=alert(1)>'], skipped: 0, mainComponentSkipped: 1, failed: 2, failedPages: 0,
    conflicts: 0, styled: 0, mirrored: 0, layoutSkipped: 3, layoutUnsupported: 2,
    layoutSubtreesSkipped: 1, styleConflicts: 0, styleMetadataConflicts: 0,
    layoutConflicts: 2, layoutMetadataConflicts: 1, styleFailed: 0, styleUnsupported: 0, layoutFailed: 2,
    layoutFailureReasons: { alignment: 0, constraints: 1, flexDirection: 0, margins: 0,
      metadata: 0, padding: 0, position: 1, target: 0 },
    rtl: false, layoutMirrored: false, layoutStateComplete: true,
    scopeDirection: 'ltr', pageId: app.penpot.currentPage.id,
    historyFailed: false, restoreAvailable: true };
  app.events.message({ source: {}, origin: app.parentOrigin, data: result });
  assert.equal(status.textContent, initial);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: result });
  assert.match(status.textContent, /Missing translation keys: <img/);
  assert.match(status.textContent, /1 tagged text layer\(s\) inside main component\(s\) were left unchanged/);
  assert.match(status.textContent, /1 component\/grid internal layout\(s\) or main component\(s\) were left unchanged/);
  assert.match(status.textContent, /2 unsupported layout target/);
  assert.match(status.textContent, /2 layout property update\(s\) failed: constraints: 1; position: 1/);
  assert.match(status.textContent, /1 unreadable RTL layout metadata record/);
  assert.match(status.textContent, /1 externally changed layout shape/);
  assert.doesNotMatch(status.textContent, /2 layer\(s\) could not be updated/);
  assert.equal(status.classList.contains('warning'), true);
  assert.equal(status.classList.contains('error'), false);
  assert.equal(app.elements.get('apply').textContent, 'Apply to current page');
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { type: 'localization-result', requestId: replies[1].requestId, ok: false, error: 'Failed' } });
  assert.equal(status.textContent, 'Failed');
});

async function importFile(app, contents, extra = {}) {
  const input = app.elements.get('translation-file');
  const blob = new Blob([contents]);
  input.files = [{ name: 'my-translations.json', size: blob.size,
    text: () => blob.text(), arrayBuffer: () => blob.arrayBuffer(), ...extra }];
  input.value = `C:\\fakepath\\${input.files[0].name}`;
  await input.listeners.change();
}

test('successful import keeps the selected filename in the native file control', async () => {
  const app = await ui();
  await importFile(app, '{"EN":{}}');
  const input = app.elements.get('translation-file');
  assert.equal(input.value, 'C:\\fakepath\\my-translations.json');
  assert.equal(input.files[0].name, 'my-translations.json');
  assert.equal(app.messages.length, 0);
});

test('local import replaces language options without applying; custom language and empty values work', async () => {
  const app = await ui(dictionary);
  const data = { de: { 'login.title': 'Hallo' }, 'zh-Hans': { 'login.title': '' } };
  await importFile(app, '\uFEFF' + JSON.stringify(data));
  assert.equal(app.messages.length, 0);
  const select = app.elements.get('language');
  assert.deepEqual(select.children.map(option => option.value), ['', 'de', 'zh-Hans']);
  assert.equal(select.value, '');
  assert.equal(app.elements.get('source').textContent, 'Source: my-translations.json');
  assert.equal(app.elements.get('translation-file').value, 'C:\\fakepath\\my-translations.json');
  select.value = 'de';
  select.listeners.change();
  assert.deepEqual(app.messages[0].translations, data);
  assert.equal(app.messages[0].language, 'de');
});

test('English language labels name common codes and variants while preserving exact selection and saved codes', async () => {
  let writes = 0;
  const layer = { name: 'i18n.title', get characters() { return this.value; },
    set characters(value) { writes++; this.value = value; }, value: 'Original' };
  const expected = [
    ['EN', 'English (EN)'], ['ES', 'Spanish (ES)'], ['FR', 'French (FR)'], ['ZH', 'Chinese (ZH)'],
    ['AR', 'Arabic (AR)'], ['ar', 'Arabic (ar)'], ['ar-SA', 'Arabic (ar-SA)'],
    ['PT', 'Portuguese (PT)'], ['pt-BR', 'Portuguese (pt-BR)'], ['pt-PT', 'Portuguese (pt-PT)'],
    ['HI', 'Hindi (HI)'], ['hi-IN', 'Hindi (hi-IN)'], ['de', 'German (de)'],
    ['JA', 'Japanese (JA)'], ['KO', 'Korean (KO)'], ['UK', 'Ukrainian (UK)'],
    ['zh-Hans', 'Chinese (zh-Hans)'], ['qaa', 'qaa'], ['toString', 'toString']
  ];
  const data = Object.fromEntries(expected.map(([code]) => [code, { title: `Text for ${code}` }]));
  const currentPage = { findShapes: () => [layer] };
  const app = await ui(data, { currentPage });
  const select = app.elements.get('language');
  assert.deepEqual(select.children.slice(1).map(option => [option.value, option.text]), expected);
  assert.equal(writes, 0);
  for (const [code] of expected) {
    select.value = code;
    select.listeners.change();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(layer.characters, data[code].title);
    assert.equal(app.messages.at(-1).language, code);
    assert.deepEqual(app.messages.at(-1).translations, data);
  }
  assert.equal(writes, expected.length);
  const reopened = await ui(undefined, { storage: app.storage, currentPage });
  assert.deepEqual(reopened.elements.get('language').children.slice(1)
    .map(option => [option.value, option.text]), expected);
  assert.equal(reopened.elements.get('language').value, 'toString');
  assert.equal(writes, expected.length);
});

test('bad imports retain the previous dictionary and selection without design writes', async () => {
  const app = await ui(dictionary);
  const select = app.elements.get('language');
  select.value = 'ES';
  const invalid = ['{', 'null', '[]', '{}', '{"EN":[]}', '{"EN":{"a":42}}',
    '{"EN":{"a":{"nested":"value"}}}', '{"invalid code":{}}',
    '{"EN":{" padded ":"x"}}', '{"EN":{"":"x"}}',
    JSON.stringify({ EN: { a: 'x'.repeat(20001) } }),
    JSON.stringify({ EN: { ['x'.repeat(201)]: 'x' } }),
    JSON.stringify(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`en-${i}`, {}]))),
    JSON.stringify({ EN: Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [`k${i}`, 'x'])) })];
  for (const contents of invalid) {
    await importFile(app, contents);
    assert.match(app.elements.get('status').textContent, /Cannot import translations/);
    assert.equal(select.disabled, false);
    assert.equal(select.value, 'ES');
    assert.equal(app.elements.get('source').textContent, 'Source: my-translations.json');
  }
  assert.equal(app.messages.length, 0);
  select.listeners.change();
  assert.deepEqual(app.messages[0].translations, dictionary);
});

test('oversize files are rejected before reading and failed reads leave import available', async () => {
  const app = await ui();
  await importFile(app, '{}', { size: 1024 * 1024 + 1,
    arrayBuffer: () => { throw new Error('must not read'); } });
  assert.match(app.elements.get('status').textContent, /1 MiB/);
  await importFile(app, '{}', { arrayBuffer: async () => { throw new Error('Cannot read file'); } });
  assert.match(app.elements.get('status').textContent, /Cannot read file/);
  assert.equal(app.elements.get('translation-file').disabled, false);
  assert.equal(app.elements.get('translation-file').value, '');
  assert.deepEqual(app.elements.get('translation-file').files, []);
  await importFile(app, '{"JA":{"title":"こんにちは"}}');
  assert.equal(app.elements.get('language').disabled, false);
  assert.equal(app.messages.length, 0);
});

test('canceling picker and scope changes preserve the selection without applying', async () => {
  const app = await ui(dictionary);
  app.elements.get('language').value = 'ES';
  app.elements.get('translation-file').value = '';
  await app.elements.get('translation-file').listeners.change();
  assert.equal(app.elements.get('language').value, 'ES');
  assert.equal(app.elements.get('source').textContent, 'Source: my-translations.json');
  app.elements.get('scope').listeners.change();
  assert.equal(app.elements.get('language').value, 'ES');
  assert.equal(app.messages.length, 0);
});

test('reselecting an edited file refreshes translations and keeps its filename', async () => {
  const app = await ui({ EN: { title: 'Before' } });
  const updated = { EN: { title: 'After' } };
  await importFile(app, JSON.stringify(updated));
  assert.equal(app.elements.get('translation-file').value, 'C:\\fakepath\\my-translations.json');
  assert.equal(app.messages.length, 0);
  const select = app.elements.get('language');
  select.value = 'EN';
  select.listeners.change();
  assert.deepEqual(app.messages[0].translations, updated);
});

test('import locks loading controls and a second import cannot race the first', async () => {
  const app = await ui(dictionary);
  let finish;
  const pending = importFile(app, '{}', { arrayBuffer: () => new Promise(resolve => { finish = resolve; }) });
  assert.equal(app.elements.get('translation-file').disabled, true);
  assert.equal(app.elements.get('choose-file').disabled, true);
  app.elements.get('choose-file').listeners.click();
  assert.equal(app.elements.get('translation-file').clicks, 0);
  assert.equal(app.elements.get('language').disabled, true);
  await importFile(app, '{"FR":{}}');
  finish(new TextEncoder().encode('{"DE":{}}').buffer);
  await pending;
  assert.deepEqual(app.elements.get('language').children.map(option => option.value), ['', 'DE']);
  assert.equal(app.elements.get('translation-file').disabled, false);
  assert.equal(app.elements.get('choose-file').disabled, false);
});

test('byte limit accepts exactly 1 MiB and checks UTF-8 bytes rather than only character count', async () => {
  const app = await ui(dictionary);
  const json = '{"DE":{}}';
  await importFile(app, json + ' '.repeat(1024 * 1024 - json.length));
  assert.equal(app.elements.get('source').textContent, 'Source: my-translations.json');
  assert.match(app.elements.get('status').textContent, /Translations loaded/);
  const large = JSON.stringify({ JA: Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [`k${i}`, '語'.repeat(20000)])) });
  assert.ok(large.length < 1024 * 1024);
  await importFile(app, large, { size: 1 }); // Recheck actual text even if metadata is unreliable.
  assert.match(app.elements.get('status').textContent, /1 MiB/);
  assert.deepEqual(app.elements.get('language').children.map(option => option.value), ['', 'DE']);
});

test('malformed UTF-8 reimports preserve the active and saved dictionary without writes', async () => {
  let writes = 0;
  let characters = 'Original';
  const layer = { name: 'i18n.title', get characters() { return characters; },
    set characters(value) { characters = value; writes++; } };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage: { findShapes: () => [layer] } });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  const saved = Array.from(app.storage.entries());
  const invalidSequences = [[0xff], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xe2, 0x82]];
  for (const sequence of invalidSequences) {
    const bytes = Buffer.concat([Buffer.from('{"EN":{"title":"'), Buffer.from(sequence), Buffer.from('"}}')]);
    await importFile(app, bytes, { name: 'invalid-encoding.json' });
    assert.match(app.elements.get('status').textContent, /UTF-8/);
    assert.equal(app.elements.get('source').textContent, 'Source: my-translations.json');
    assert.equal(app.elements.get('language').value, 'EN');
    assert.equal(app.elements.get('choose-file').disabled, false);
    assert.equal(app.elements.get('apply').disabled, false);
    assert.deepEqual(Array.from(app.storage.entries()), saved);
    assert.equal(writes, 1);
    assert.equal(app.messages.length, 1);
    assert.equal(characters, 'Hello');
  }
  // U+FFFD is valid data when explicitly encoded, rather than a decoder substitution.
  await importFile(app, '\uFEFF{"EN":{"title":"你好 \ufffd 😀"}}');
  assert.equal(characters, '你好 \ufffd 😀');
  assert.equal(writes, 2);
  assert.equal(app.messages.length, 2);
});

test('failed startup storage sends release controls and require file context before applying', async () => {
  const options = { failStorageSend: 'load' };
  const app = await ui(undefined, options);
  for (const id of ['translation-file', 'choose-file', 'scope']) {
    assert.equal(app.elements.get(id).disabled, false);
  }
  assert.match(app.elements.get('remember-status').textContent, /reopen/i);
  assert.doesNotMatch(app.elements.get('remember-status').textContent, /SANITIZED/);
  await importFile(app, '{"EN":{"title":"Hello"}}');
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(app.messages.length, 0, 'never apply without a captured design-file identity');
  assert.equal(app.elements.get('apply').disabled, true);
});

test('failed storage saves do not block language changes or valid reimport application', async () => {
  const layer = { name: 'i18n.title', characters: 'Original' };
  const options = { currentPage: { findShapes: () => [layer] } };
  const app = await ui({ EN: { title: 'Hello' } }, options);
  const saved = Array.from(app.storage.entries());
  options.failStorageSend = 'save';
  app.elements.get('language').value = 'EN';
  assert.doesNotThrow(() => app.elements.get('language').listeners.change());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.characters, 'Hello');
  assert.equal(app.messages.length, 1);
  await importFile(app, '{"EN":{"title":"Updated"}}', { name: 'updated.json' });
  assert.equal(layer.characters, 'Updated');
  assert.equal(app.messages.length, 2);
  assert.equal(app.elements.get('source').textContent, 'Source: updated.json');
  assert.equal(app.elements.get('translation-file').files[0].name, 'updated.json');
  assert.match(app.elements.get('remember-status').textContent, /older saved copy may remain/);
  assert.doesNotMatch(app.elements.get('remember-status').textContent, /SANITIZED/);
  assert.doesNotMatch(app.elements.get('status').textContent, /Cannot import/);
  assert.deepEqual(Array.from(app.storage.entries()), saved);
  assert.equal(app.elements.get('apply').disabled, false);
  options.failStorageSend = null;
  await importFile(app, '{"EN":{"title":"Saved again"}}');
  assert.equal(layer.characters, 'Saved again');
  assert.equal(JSON.parse(Array.from(app.storage.values())[0]).language, 'EN');
});

test('failed forget sends retain the import, release every control and allow retrying', async () => {
  const layer = { name: 'i18n.title', characters: 'Original' };
  const options = { currentPage: { findShapes: () => [layer] } };
  const app = await ui({ EN: { title: 'Hello' } }, options);
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  const saved = Array.from(app.storage.entries());
  options.failStorageSend = 'forget';
  assert.doesNotThrow(() => app.elements.get('forget').listeners.click());
  for (const id of ['translation-file', 'choose-file', 'language', 'scope', 'apply', 'forget']) {
    assert.equal(app.elements.get(id).disabled, false);
  }
  assert.equal(app.elements.get('language').value, 'EN');
  assert.equal(app.elements.get('source').textContent, 'Source: my-translations.json');
  assert.match(app.elements.get('remember-status').textContent, /not cleared/);
  assert.doesNotMatch(app.elements.get('remember-status').textContent, /SANITIZED/);
  assert.deepEqual(Array.from(app.storage.entries()), saved);
  assert.equal(app.messages.length, 1);
  assert.equal(layer.characters, 'Hello');
  options.failStorageSend = null;
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.storage.size, 0);
  assert.equal(app.elements.get('language').disabled, true);
  assert.equal(app.messages.length, 1);
});

test('entry limits count all language maps and accept boundary lengths and literal prototype keys', async () => {
  const app = await ui(dictionary);
  const keys = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`k${i}`, '']));
  await importFile(app, JSON.stringify({ EN: keys }));
  assert.match(app.elements.get('status').textContent, /Translations loaded/);
  await importFile(app, JSON.stringify({ EN: keys, FR: { extra: '' } }));
  assert.match(app.elements.get('status').textContent, /10,000/);
  await importFile(app, JSON.stringify({ EN: { ['k'.repeat(200)]: 'x'.repeat(20000) } }));
  assert.match(app.elements.get('status').textContent, /Translations loaded/);
  await importFile(app, '{"EN":{"__proto__":"literal","toString":"also literal"}}');
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(app.messages[0].translations.EN.__proto__, 'literal');
});

test('reopening restores the file and language per design file without applying', async () => {
  const storage = new Map();
  const first = await ui({ EN: { title: 'Hello' }, ES: { title: 'Hola' } }, { storage });
  first.elements.get('language').value = 'ES';
  first.elements.get('language').listeners.change();
  const reopened = await ui(undefined, { storage });
  assert.equal(reopened.elements.get('language').value, 'ES');
  assert.equal(reopened.elements.get('apply').disabled, false);
  assert.equal(reopened.elements.get('source').textContent, 'Source: my-translations.json (saved copy)');
  assert.equal(reopened.elements.get('translation-file').value, '');
  assert.equal(reopened.messages.length, 0);
  const other = await ui(undefined, { storage, fileId: 'file-b' });
  assert.equal(other.elements.get('language').disabled, true);
  assert.equal(other.elements.get('apply').disabled, true);
  await importFile(other, '{"JA":{"title":"こんにちは"}}');
  other.elements.get('language').value = 'JA';
  other.elements.get('language').listeners.change();
  const again = await ui(undefined, { storage });
  assert.equal(again.elements.get('language').value, 'ES');
  assert.equal(storage.size, 2);
});

test('language changes write text; first import, scope changes and forgetting do not', async () => {
  const app = await ui();
  let writes = 0;
  const layer = { name: 'i18n.title', characters: 'Original' };
  Object.defineProperty(layer, 'characters', {
    get() { return this.value; },
    set(value) { assert.equal(value, 'Hello'); writes++; this.value = value; }
  });
  layer.value = 'Original';
  app.penpot.currentFile.pages = [{ findShapes: () => [layer] }];
  app.penpot.currentPage = app.penpot.currentFile.pages[0];
  await importFile(app, '{"EN":{"title":"Hello"}}');
  assert.equal(writes, 0);
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(writes, 1);
  await new Promise(resolve => setImmediate(resolve));
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  assert.equal(writes, 1);
  app.elements.get('apply').listeners.click();
  assert.equal(writes, 1);
  await new Promise(resolve => setImmediate(resolve));
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  assert.equal(app.storage.size, 0);
  assert.equal(app.elements.get('language').disabled, true);
  assert.equal(app.elements.get('apply').disabled, true);
  assert.equal(app.elements.get('translation-file').value, '');
  assert.equal(app.elements.get('source').textContent, 'Source: no file selected');
});

test('reimport retains an available language, clears a missing one and preserves storage on invalid input', async () => {
  const app = await ui(dictionary);
  app.elements.get('language').value = 'ES';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  await importFile(app, '{"ES":{"title":"New"}}');
  assert.equal(app.elements.get('language').value, 'ES');
  const saved = Array.from(app.storage.values());
  await importFile(app, '{');
  assert.deepEqual(Array.from(app.storage.values()), saved);
  assert.equal(app.elements.get('language').value, 'ES');
  await importFile(app, '{"FR":{}}');
  assert.equal(app.elements.get('language').value, '');
  assert.equal(app.elements.get('apply').disabled, true);
  assert.equal(app.messages.length, 2);
  assert.equal(app.messages[1].translations.ES.title, 'New');
});

test('forgetting one file keeps other files and survives a restart', async () => {
  const storage = new Map();
  const appA = await ui(dictionary, { storage });
  await ui({ JA: {} }, { storage, fileId: 'file-b' });
  appA.elements.get('forget').listeners.click();
  assert.equal(appA.elements.get('translation-file').disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  const reopened = await ui(undefined, { storage });
  const other = await ui(undefined, { storage, fileId: 'file-b' });
  assert.equal(reopened.elements.get('language').disabled, true);
  assert.equal(other.elements.get('language').disabled, false);
  assert.equal(storage.size, 1);
});

test('storage failures leave session imports usable and failed forgetting preserves the import', async () => {
  const fail = () => { throw new Error('private error details'); };
  const app = await ui(undefined, { localStorage: { getItem: fail, setItem: fail, removeItem: fail } });
  assert.equal(app.elements.get('translation-file').disabled, false);
  assert.match(app.elements.get('remember-status').textContent, /unavailable/);
  await importFile(app, '{"EN":{}}');
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('remember-status').textContent, /older saved copy may remain/);
  assert.doesNotMatch(app.elements.get('remember-status').textContent, /private/);
  assert.equal(app.elements.get('apply').disabled, false);
  assert.equal(app.elements.get('apply').hidden, false);
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('language').value, 'EN');
  assert.equal(app.elements.get('apply').disabled, false);
  assert.equal(app.elements.get('translation-file').disabled, false);
  assert.match(app.elements.get('remember-status').textContent, /not cleared/);
});

test('startup locks controls and ignores foreign or stale storage replies', async () => {
  const replies = [];
  const app = await ui(undefined, { holdReplies: replies });
  assert.equal(app.elements.get('translation-file').disabled, true);
  assert.equal(app.elements.get('scope').disabled, true);
  assert.equal(app.elements.get('forget').disabled, true);
  await importFile(app, '{"EN":{}}');
  assert.equal(app.storageRequests.length, 1);
  app.events.message({ source: {}, origin: app.parentOrigin, data: replies[0] });
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], requestId: 99 } });
  assert.equal(app.elements.get('translation-file').disabled, true);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[0] });
  assert.equal(app.elements.get('translation-file').disabled, false);
  await importFile(app, '{"EN":{}}');
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[1], ok: false } });
  assert.match(app.elements.get('remember-status').textContent, /Saving/);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[2] });
  assert.match(app.elements.get('remember-status').textContent, /Saved for this design/);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[0] });
  assert.equal(app.elements.get('language').value, 'EN');
  assert.equal(app.messages.length, 1);
});

test('invalid stored data and malformed load replies restore controls without using the dictionary', async () => {
  for (const record of [
    null,
    { version: 1, name: 'x', text: '{"EN":{}}', language: 'EN' },
    { version: 2, name: 'x', language: 'FR', translations: { EN: {} } },
    { version: 2, name: 'x', language: '', translations: { EN: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, '語'.repeat(20000)])) } }
  ]) {
    const replies = [];
    const app = await ui(undefined, { holdReplies: replies });
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], record, ok: record === null ? 'yes' : true } });
    assert.equal(app.elements.get('language').disabled, true);
    assert.equal(app.elements.get('translation-file').disabled, false);
    assert.equal(app.elements.get('apply').disabled, true);
    assert.equal(app.messages.length, 0);
  }
  const storage = new Map([['localization.saved-import.v1:file-a', '{']]);
  const app = await ui(undefined, { storage });
  assert.match(app.elements.get('remember-status').textContent, /invalid data/);
  assert.equal(app.elements.get('forget').disabled, false);
  assert.equal(app.elements.get('forget-all').disabled, false);
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(storage.size, 0);
});

test('a file switch rejects saving, forgetting and applying the old dictionary', async () => {
  const app = await ui({ EN: { title: 'Hello' } });
  const saved = Array.from(app.storage.entries());
  let writes = 0;
  app.penpot.currentFile = { id: 'file-b', pages: [{ findShapes: () => [{
    name: 'i18n.title', get characters() { return 'Original'; }, set characters(value) { writes++; }
  }] }] };
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('status').textContent, /Design file changed/);
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(app.storage.entries()), saved);
  assert.equal(writes, 0);
  assert.equal(app.elements.get('translation-file').disabled, false);
});

test('saved filenames and literal prototype keys survive reopening as text', async () => {
  const app = await ui();
  const name = '<img src=x onerror=alert(1)>.json';
  await importFile(app, '{"EN":{"__proto__":"literal","toString":"also literal"}}', { name });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  const reopened = await ui(undefined, { storage: app.storage });
  assert.equal(reopened.elements.get('source').textContent, `Source: ${name} (saved copy)`);
  assert.equal(reopened.elements.get('language').value, 'EN');
  assert.equal(reopened.messages.length, 0);
  reopened.elements.get('apply').listeners.click();
  assert.deepEqual(reopened.messages[0].translations, JSON.parse('{"EN":{"__proto__":"literal","toString":"also literal"}}'));
});

test('saved copy shows its filename without an empty native picker and can be replaced', async () => {
  const first = await ui(dictionary);
  const app = await ui(undefined, { storage: first.storage });
  const input = app.elements.get('translation-file');
  const choose = app.elements.get('choose-file');
  assert.equal(input.value, '');
  assert.match(app.elements.get('source').textContent, /my-translations.json \(saved copy\)/);
  assert.equal(input.hidden, true, 'hide the native no-file-chosen label when using a saved copy');
  assert.equal(choose.textContent, 'Replace or reload JSON…');
  choose.listeners.click();
  assert.equal(input.clicks, 1);
  await input.listeners.change(); // Canceling leaves the active saved copy in place.
  assert.match(app.elements.get('source').textContent, /my-translations.json \(saved copy\)/);
  await importFile(app, '{');
  assert.match(app.elements.get('source').textContent, /my-translations.json \(saved copy\)/);
  assert.equal(choose.textContent, 'Replace or reload JSON…');
  await importFile(app, '{"JA":{}}', { name: 'replacement.json' });
  assert.equal(app.elements.get('source').textContent, 'Source: replacement.json');
  assert.equal(input.hidden, true);
  choose.listeners.click();
  assert.equal(input.value, ''); // Reimporting the same file must produce a fresh change.
  await input.listeners.change();
  assert.equal(app.elements.get('source').textContent, 'Source: replacement.json');
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(choose.textContent, 'Choose JSON file…');
  assert.equal(input.hidden, true);
  assert.equal(app.messages.length, 0);
});

test('default scope applies only to the current page and resets on reopening', async () => {
  const app = await ui({ EN: { title: 'Hello' } });
  const current = { name: 'i18n.title', characters: 'Current original' };
  const other = { name: 'i18n.title', characters: 'Other original' };
  app.penpot.currentPage = { findShapes: () => [current] };
  app.penpot.currentFile.pages = [app.penpot.currentPage, { findShapes: () => [other] }];
  assert.equal(app.elements.get('scope').value, 'page');
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(current.characters, 'Hello');
  assert.equal(other.characters, 'Other original');
  await new Promise(resolve => setImmediate(resolve));
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  assert.equal(other.characters, 'Other original');
  app.elements.get('apply').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(other.characters, 'Hello');
  const reopened = await ui(undefined, { storage: app.storage });
  assert.equal(reopened.elements.get('language').value, 'EN');
  assert.equal(reopened.elements.get('scope').value, 'page');
  assert.equal(reopened.messages.length, 0);
});

test('a valid reimport automatically reapplies the selected language once using fresh strings and chosen scope', async () => {
  const writes = [];
  function layer(name) {
    let characters = 'Original';
    return { name: 'i18n.title', get characters() { return characters; },
      set characters(value) { characters = value; writes.push([name, value]); } };
  }
  const current = layer('current'), other = layer('other');
  const currentPage = { findShapes: () => [current] };
  const app = await ui({ ES: { title: 'Before' } }, {
    currentPage, pages: [currentPage, { findShapes: () => [other] }]
  });
  assert.deepEqual(writes, []);
  app.elements.get('language').value = 'ES';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [['current', 'Before']]);
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  assert.equal(writes.length, 1);
  await importFile(app, '{"ES":{"title":"After"}}');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [['current', 'Before'], ['current', 'After'], ['other', 'After']]);
  assert.equal(app.messages.length, 2);
  assert.equal(app.messages[1].requestId, 2);
  assert.equal(app.messages[1].language, 'ES');
  assert.equal(app.messages[1].scope, 'file');
  assert.match(app.elements.get('status').textContent, /updated 2 text layer/);
  assert.equal(app.elements.get('language').disabled, false);
});

test('mixed-style layers remain unchanged and the status explains the skip', async () => {
  let writes = 0;
  const layer = { name: 'i18n.title', fontWeight: 'mixed',
    get characters() { return 'Original'; },
    set characters(value) { writes++; } };
  const app = await ui({ EN: { title: 'Hello' } }, {
    currentPage: { findShapes: () => [layer] }
  });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 0);
  assert.equal(layer.characters, 'Original');
  assert.match(app.elements.get('status').textContent, /1 mixed-style layer\(s\) skipped to preserve formatting/);
  assert.equal(app.elements.get('apply').textContent, 'Apply to current page');
});

test('failed, canceled and missing-language reimports cause no design writes', async () => {
  let writes = 0;
  const layer = { name: 'i18n.title', value: 'Original', get characters() { return this.value; },
    set characters(value) { this.value = value; writes++; } };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage: { findShapes: () => [layer] } });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  const saved = Array.from(app.storage.entries());
  app.elements.get('choose-file').listeners.click();
  await app.elements.get('translation-file').listeners.change();
  await importFile(app, '{');
  await importFile(app, '{}', { size: 1024 * 1024 + 1 });
  await importFile(app, '{}', { arrayBuffer: async () => { throw new Error('Read failed'); } });
  await importFile(app, '{"EN":{"title":"New"},"ES":{"title":1}}');
  assert.equal(writes, 1);
  assert.equal(app.messages.length, 1);
  assert.deepEqual(Array.from(app.storage.entries()), saved);
  assert.equal(app.elements.get('language').value, 'EN');
  await importFile(app, '{"ES":{"title":"Hola"}}');
  assert.equal(app.elements.get('language').value, '');
  assert.equal(app.elements.get('apply').disabled, true);
  assert.equal(writes, 1);
  assert.equal(app.messages.length, 1);
});

test('restoring a saved language causes no writes but reimporting it applies', async () => {
  const first = await ui({ EN: { title: 'Hello' } });
  first.elements.get('language').value = 'EN';
  first.elements.get('language').listeners.change();
  let writes = 0;
  const layer = { name: 'i18n.title', value: 'Original', get characters() { return this.value; },
    set characters(value) { assert.equal(value, 'Updated'); this.value = value; writes++; } };
  const app = await ui(undefined, { storage: first.storage, currentPage: { findShapes: () => [layer] } });
  assert.equal(writes, 0);
  assert.equal(app.elements.get('language').value, 'EN');
  assert.equal(app.messages.length, 0);
  await importFile(app, '{"EN":{"title":"Updated"}}');
  assert.equal(writes, 1);
  assert.equal(app.messages.length, 1);
});

test('applying locks all conflicting actions and only the matching parent result releases them', async () => {
  const replies = [];
  let writes = 0;
  const layer = { name: 'i18n.title', value: 'Original', get characters() { return this.value; },
    set characters(value) { this.value = value; writes++; } };
  const app = await ui({ EN: { title: 'Hello' }, ES: { title: 'Hola' } }, {
    currentPage: { findShapes: () => [layer] }, holdApplyReplies: replies
  });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  const controlIds = ['translation-file', 'choose-file', 'language', 'scope', 'apply', 'restore', 'forget'];
  for (const id of controlIds) assert.equal(app.elements.get(id).disabled, true);
  const saved = Array.from(app.storage.entries());
  app.elements.get('apply').listeners.click();
  app.elements.get('choose-file').listeners.click();
  app.elements.get('forget').listeners.click();
  app.elements.get('language').listeners.change();
  await importFile(app, '{"EN":{"title":"Ignored"}}');
  assert.equal(app.messages.length, 1);
  assert.equal(app.elements.get('translation-file').clicks, 0);
  assert.equal(writes, 1);
  assert.deepEqual(Array.from(app.storage.entries()), saved);
  app.events.message({ source: {}, origin: app.parentOrigin, data: replies[0] });
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], requestId: 99 } });
  assert.equal(app.elements.get('language').disabled, true);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[0] });
  for (const id of controlIds) assert.equal(app.elements.get(id).disabled, false);
  assert.equal(app.elements.get('apply').hidden, false);
  app.elements.get('language').value = 'ES';
  app.elements.get('language').listeners.change();
  const status = app.elements.get('status').textContent;
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[0] });
  assert.equal(app.elements.get('language').disabled, true);
  assert.equal(app.elements.get('status').textContent, status);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[1] });
  assert.equal(app.elements.get('language').disabled, false);
  assert.equal(writes, 2);
});

test('restore returns plugin-written text to its session baseline and updates its availability', async () => {
  const layer = { name: 'i18n.title', characters: 'Original' };
  const currentPage = { findShapes: () => [layer] };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage });
  const restore = app.elements.get('restore');
  assert.equal(restore.disabled, true);
  assert.match(html, /Closing the plugin clears only text recovery/);

  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.characters, 'Hello');
  assert.equal(restore.disabled, false);
  assert.equal(restore.textContent, 'Restore current page');

  restore.listeners.click();
  assert.equal(restore.disabled, true);
  assert.equal(restore.textContent, 'Restoring…');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.characters, 'Original');
  assert.equal(restore.disabled, true);
  assert.match(app.elements.get('status').textContent, /Restored 1 text layer/);
  assert.deepEqual(app.messages.map(message => message.type),
    ['apply-language', 'restore-localization']);
  assert.deepEqual(app.historyEvents.map(event => event[0]),
    ['begin', 'finish', 'begin', 'finish']);
});

test('restore leaves external edits and layers deleted outside the plugin unchanged with visible conflict details', async () => {
  const layers = [
    { name: 'i18n.title', characters: 'First original' },
    { name: 'i18n.title', characters: 'Second original' }
  ];
  const currentPage = { findShapes: () => layers };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  layers[0].characters = 'External edit';
  layers.splice(1, 1);

  app.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layers[0].characters, 'External edit');
  assert.match(app.elements.get('status').textContent, /1 externally changed layer/);
  assert.match(app.elements.get('status').textContent,
    /1 recovery target\(s\) could not be restored.*deleted outside the plugin/);
  assert.equal(app.elements.get('restore').disabled, false);
});

test('restore follows page and file scope while a reopened plugin has no recovery journal', async () => {
  const current = { name: 'i18n.title', characters: 'Current original' };
  const other = { name: 'i18n.title', characters: 'Other original' };
  const currentPage = { findShapes: () => [current] };
  const otherPage = { findShapes: () => [other] };
  const app = await ui({ EN: { title: 'Hello' } }, {
    currentPage, pages: [currentPage, otherPage]
  });
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.characters, 'Hello');
  assert.equal(other.characters, 'Hello');

  app.elements.get('scope').value = 'page';
  app.elements.get('scope').listeners.change();
  app.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.characters, 'Current original');
  assert.equal(other.characters, 'Hello');
  assert.equal(app.elements.get('restore').disabled, true,
    'current-page restore disables once the active page has no remaining session text recovery');

  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('restore').disabled, false,
    'switching to file scope re-enables restore for session text recovery on other pages');
  app.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(other.characters, 'Other original');
  assert.equal(app.elements.get('restore').disabled, true);

  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('restore').disabled, false);
  const reopened = await ui(undefined, {
    storage: app.storage, currentPage, pages: [currentPage, otherPage]
  });
  assert.equal(reopened.elements.get('restore').disabled, true);
});

test('scope changes supersede pending recovery-status checks', async () => {
  const replies = [];
  const app = await ui(undefined, { holdRecoveryReplies: replies });
  assert.equal(app.recoveryRequests.length, 1);
  const firstRequestId = app.recoveryRequests[0].requestId;

  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  assert.equal(app.recoveryRequests.length, 2);
  const secondRequestId = app.recoveryRequests[1].requestId;
  assert.ok(secondRequestId > firstRequestId);

  app.events.message({ source: app.parent, origin: app.parentOrigin,
    data: { ...replies[0], requestId: firstRequestId, restoreAvailable: false } });
  assert.equal(app.elements.get('restore').disabled, true, 'the stale page reply is ignored');
  app.events.message({ source: app.parent, origin: app.parentOrigin,
    data: { ...replies[1], requestId: secondRequestId, restoreAvailable: true } });
  assert.equal(app.elements.get('restore').disabled, false,
    'the current file-scope reply controls availability');
});

test('restore reports page traversal and unreadable metadata without hiding text recovery', async () => {
  const pluginData = new Map([['localization.rtl.v1', '{invalid']]);
  const layer = { id: 'restore-warning-layer', name: 'i18n.title', characters: 'Original',
    direction: 'ltr', align: 'left',
    getPluginData: key => pluginData.get(key) || '', setPluginData() {} };
  let failUnfilteredTraversal = false;
  const currentPage = { findShapes(criteria) {
    if (!criteria && failUnfilteredTraversal) throw new Error('Page unavailable');
    return [layer];
  } };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.characters, 'Hello');

  failUnfilteredTraversal = true;
  app.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.characters, 'Original');
  assert.match(app.elements.get('status').textContent, /1 page\(s\) could not be processed/);
  assert.equal(app.elements.get('status').classList.contains('error'), true);

  failUnfilteredTraversal = false;
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  app.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('status').textContent,
    /1 unreadable RTL recovery metadata record/);
  assert.equal(app.elements.get('status').classList.contains('warning'), true);
  assert.equal(app.elements.get('status').classList.contains('error'), false);
});

test('restore locks controls and ignores malformed, stale and foreign replies', async () => {
  const replies = [];
  const layer = { name: 'i18n.title', characters: 'Original' };
  const app = await ui({ EN: { title: 'Hello' } }, {
    currentPage: { findShapes: () => [layer] }, holdRestoreReplies: replies
  });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  app.elements.get('restore').listeners.click();
  for (const id of ['translation-file', 'choose-file', 'language', 'scope', 'apply', 'restore', 'forget']) {
    assert.equal(app.elements.get(id).disabled, true);
  }
  app.events.message({ source: {}, origin: app.parentOrigin, data: replies[0] });
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], requestId: 99 } });
  assert.equal(app.elements.get('scope').disabled, true);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], conflicts: -1 } });
  assert.match(app.elements.get('status').textContent, /Invalid restore result/);
  assert.equal(app.elements.get('scope').disabled, false);
  assert.equal(app.elements.get('restore').disabled, false);

  app.elements.get('restore').listeners.click();
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[1], scopeDirection: 'sideways' } });
  assert.match(app.elements.get('status').textContent, /Invalid restore result/);
  assert.equal(app.elements.get('restore').disabled, false);
});

test('malformed matching results release controls with an error instead of showing false success', async () => {
  for (const malformed of [{ ok: 'true' }, { changed: -1 }, { skipped: -1 }, { missing: null },
    { missing: [42] }, { language: 'FR' }, { scopeDirection: 'sideways' }, { pageId: '' },
    { scopeDirection: 'ltr', pageId: null }, { scopeDirection: null, pageId: 'page-1' }]) {
    const replies = [];
    const app = await ui({ EN: {} }, { holdApplyReplies: replies });
    app.elements.get('language').value = 'EN';
    app.elements.get('language').listeners.change();
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], ...malformed } });
    assert.match(app.elements.get('status').textContent, /Invalid localization result/);
    assert.equal(app.elements.get('language').disabled, false);
    assert.equal(app.elements.get('choose-file').disabled, false);
    assert.equal(app.elements.get('apply').disabled, false);
  }
});

test('failed automatic applies and transport errors release controls and allow retrying', async () => {
  const options = { failApplySend: true };
  const app = await ui({ EN: { title: 'Hello' } }, options);
  let writes = 0;
  const layer = { name: 'i18n.title', value: 'Original', get characters() { return this.value; },
    set characters(value) { this.value = value; writes++; } };
  app.penpot.currentPage = { findShapes: () => [layer] };
  app.penpot.currentFile.pages = [app.penpot.currentPage];
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(writes, 0);
  assert.match(app.elements.get('status').textContent, /Cannot send/);
  assert.equal(app.elements.get('apply').disabled, false);
  options.failApplySend = false;
  app.penpot.currentPage = { findShapes() { throw new Error('Page unavailable'); } };
  app.penpot.currentFile.pages = [app.penpot.currentPage];
  app.elements.get('apply').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('status').textContent, /page\(s\) could not be processed/);
  assert.equal(app.elements.get('choose-file').disabled, false);
  app.penpot.currentPage = { findShapes: () => [layer] };
  app.penpot.currentFile.pages = [app.penpot.currentPage];
  await importFile(app, '{"EN":{"title":"Updated"}}');
  assert.equal(writes, 1);
  assert.equal(app.elements.get('language').disabled, false);
});

test('switching design files during a reimport rejects automatic saving and applying', async () => {
  let writes = 0;
  const layer = { name: 'i18n.title', value: 'Original', get characters() { return this.value; },
    set characters(value) { this.value = value; writes++; } };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage: { findShapes: () => [layer] } });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  const saved = Array.from(app.storage.entries());
  let finish;
  const pending = importFile(app, '{}', { arrayBuffer: () => new Promise(resolve => { finish = resolve; }) });
  await new Promise(resolve => setImmediate(resolve));
  app.penpot.currentFile = { id: 'file-b', pages: [] };
  finish(new TextEncoder().encode('{"EN":{"title":"Updated"}}').buffer);
  await pending;
  assert.equal(writes, 1);
  assert.deepEqual(Array.from(app.storage.entries()), saved);
  assert.match(app.elements.get('status').textContent, /Design file changed/);
  assert.equal(app.elements.get('language').disabled, false);
  assert.equal(app.elements.get('choose-file').disabled, false);
});

test('page-scoped reimport captures context before reading and rejects navigation changes', async () => {
  const current = { name: 'i18n.title', characters: 'Current original' };
  const other = { name: 'i18n.title', characters: 'Other original' };
  const currentPage = { findShapes: () => [current] };
  const otherPage = { findShapes: () => [other] };
  const app = await ui({ EN: { title: 'Before' } }, {
    currentPage, pages: [currentPage, otherPage]
  });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.characters, 'Before');
  let finish;
  const pending = importFile(app, '{}', {
    arrayBuffer: () => new Promise(resolve => { finish = resolve; })
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function', 'the context reply arrives before file reading starts');
  const capturedPageId = app.contextRequests.at(-1).requestId;
  assert.ok(Number.isSafeInteger(capturedPageId));
  app.penpot.currentPage = otherPage;
  finish(new TextEncoder().encode('{"EN":{"title":"After"}}').buffer);
  await pending;
  assert.equal(current.characters, 'Before');
  assert.equal(other.characters, 'Other original');
  assert.match(app.elements.get('status').textContent, /Page changed while reading translations/);
  assert.equal(app.elements.get('apply').disabled, false);
  assert.equal(app.messages.at(-1).pageId, currentPage.id);
});

test('file-scoped reimport remains valid when the active page changes during reading', async () => {
  const current = { name: 'i18n.title', characters: 'Current original' };
  const other = { name: 'i18n.title', characters: 'Other original' };
  const currentPage = { findShapes: () => [current] };
  const otherPage = { findShapes: () => [other] };
  const app = await ui({ EN: { title: 'Before' } }, {
    currentPage, pages: [currentPage, otherPage]
  });
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  let finish;
  const pending = importFile(app, '{}', {
    arrayBuffer: () => new Promise(resolve => { finish = resolve; })
  });
  await new Promise(resolve => setImmediate(resolve));
  app.penpot.currentPage = otherPage;
  finish(new TextEncoder().encode('{"EN":{"title":"After"}}').buffer);
  await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.characters, 'After');
  assert.equal(other.characters, 'After');
  assert.equal(app.messages.at(-1).scope, 'file');
  assert.equal(app.messages.at(-1).pageId, currentPage.id);
});

test('context transport and malformed replies stop imports before file reads and release controls', async () => {
  let reads = 0;
  const failed = await ui(undefined, { failContextSend: true });
  await importFile(failed, '{"EN":{}}', { arrayBuffer() { reads++; return new ArrayBuffer(); } });
  assert.equal(reads, 0);
  assert.match(failed.elements.get('status').textContent, /Cannot capture the current design page/);
  assert.equal(failed.elements.get('choose-file').disabled, false);

  const replies = [];
  const app = await ui(undefined, { holdContextReplies: replies });
  const pending = importFile(app, '{"EN":{}}');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('scope').disabled, true);
  app.events.message({ source: {}, origin: app.parentOrigin, data: replies[0] });
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], requestId: 99 } });
  assert.equal(app.elements.get('scope').disabled, true);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], pageId: 42 } });
  await pending;
  assert.match(app.elements.get('status').textContent, /Cannot capture the current design page/);
  assert.equal(app.elements.get('scope').disabled, false);
  assert.equal(app.messages.length, 0);
});

test('apply button stays visible and can translate newly added text without switching language or reimporting', async () => {
  const current = { name: 'i18n.title', characters: 'Current original' };
  const other = { name: 'i18n.title', characters: 'Other original' };
  const currentLayers = [current];
  const currentPage = { findShapes: () => currentLayers };
  const app = await ui(undefined, { currentPage, pages: [currentPage, { findShapes: () => [other] }] });
  const button = app.elements.get('apply');
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, true);
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  assert.equal(button.textContent, 'Apply to all pages');
  button.listeners.click();
  assert.equal(app.messages.length, 0);
  app.elements.get('scope').value = 'page';
  app.elements.get('scope').listeners.change();
  await importFile(app, '{"EN":{"title":"Hello"}}');
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, true);
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, 'Applying…');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Apply to current page');
  assert.equal(app.messages.length, 1);
  const added = { name: 'i18n.title', characters: 'Newly added original' };
  currentLayers.push(added);
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(added.characters, 'Hello');
  assert.equal(app.messages.length, 2);
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Apply to all pages');
  assert.equal(other.characters, 'Other original');
  assert.equal(app.messages.length, 2);
  assert.match(app.elements.get('status').textContent, /Scope changed. Apply the selected language/);
  app.elements.get('scope').value = 'page';
  app.elements.get('scope').listeners.change();
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Apply to current page');
  assert.equal(app.messages.length, 2);
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(other.characters, 'Hello');
  assert.equal(button.hidden, false);
  assert.equal(app.messages.length, 3);
  app.elements.get('scope').value = 'page';
  app.elements.get('scope').listeners.change();
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Apply to current page');
  await importFile(app, '{"EN":{"title":"Updated"}}');
  assert.equal(current.characters, 'Updated');
  assert.equal(other.characters, 'Hello');
  assert.equal(button.hidden, false);
  assert.equal(app.messages.length, 4);
});

test('saved selections can be applied immediately and forgetting disables the visible button', async () => {
  const first = await ui({ EN: { title: 'Hello' } });
  first.elements.get('language').value = 'EN';
  first.elements.get('language').listeners.change();
  const current = { name: 'i18n.title', characters: 'Original' };
  const app = await ui(undefined, { storage: first.storage, currentPage: { findShapes: () => [current] } });
  const button = app.elements.get('apply');
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Apply to current page');
  assert.equal(current.characters, 'Original');
  assert.equal(app.messages.length, 0);
  await importFile(app, '{');
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Apply to current page');
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.characters, 'Hello');
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  assert.equal(button.hidden, false);
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, true);
  assert.equal(app.messages.length, 1);
});

test('partial layer failures show Try again and a successful retry restores the scope label', async () => {
  let fail = true;
  let characters = 'Original';
  let writes = 0;
  const layer = { name: 'i18n.title', get characters() { return characters; },
    set characters(value) {
      if (fail) throw new Error('Layer unavailable');
      characters = value;
      writes++;
    } };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage: { findShapes: () => [layer] } });
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  const button = app.elements.get('apply');
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Try again');
  assert.equal(writes, 0);
  fail = false;
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Apply to current page');
  assert.equal(button.disabled, false);
});

test('a focused apply button retains focus after success and failure', async () => {
  const first = await ui(dictionary);
  first.elements.get('language').value = 'EN';
  first.elements.get('language').listeners.change();
  const options = { storage: first.storage };
  const app = await ui(undefined, options);
  const button = app.elements.get('apply');
  button.focus();
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(button.hidden, false);
  assert.equal(app.document.activeElement, button);
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  options.failApplySend = true;
  button.focus();
  button.listeners.click();
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Try again');
  assert.equal(app.document.activeElement, button);
});

test('Choose a language is a disabled placeholder after imports and reset', async () => {
  assert.match(html, /<option value="" disabled selected>Choose a language<\/option>/);
  const app = await ui(dictionary);
  const select = app.elements.get('language');
  assert.equal(select.value, '');
  assert.equal(select.children[0].disabled, true);
  assert.ok(select.children.slice(1).every(option => option.disabled === false));
  select.value = 'EN';
  select.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(select.value, 'EN');
  assert.equal(select.children[0].disabled, true);
  await importFile(app, '{"JA":{}}');
  assert.equal(select.value, '');
  assert.equal(select.children[0].disabled, true);
  assert.equal(select.children[1].disabled, false);
  assert.equal(app.messages.length, 1);
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(select.children[0].disabled, true);
  assert.equal(select.disabled, true);
  assert.equal(app.messages.length, 1);
});

function directionalPage(direction) {
  const root = { id: 'root' };
  const makeShape = (shape) => {
    const data = new Map();
    return { ...shape, getPluginData: key => data.get(key) || '',
      setPluginData: (key, value) => data.set(key, value) };
  };
  const board = makeShape({ id: 'board', x: 0, width: 200, parent: root });
  const title = makeShape({ id: 'title', name: 'i18n.title', characters: 'Original',
    direction, align: direction === 'rtl' ? 'right' : 'left', x: direction === 'rtl' ? 150 : 20,
    width: 30, constraintsHorizontal: direction === 'rtl' ? 'right' : 'left', parent: board });
  const plain = makeShape({ id: 'plain', name: 'Untagged', characters: 'Brand',
    direction, align: 'center' });
  board.children = [title];
  const page = { root, findShapes(criteria) {
    if (!criteria) return [board, title, plain];
    return criteria.type === 'board' ? [board] : [title, plain];
  }, getShapeById(id) { return [board, title, plain].find(shape => shape.id === id) || null; } };
  return { page, title, plain };
}

test('direction switches both text and layout without a dictionary and survives reopening', async () => {
  const { page, title, plain } = directionalPage('ltr');
  const app = await ui(undefined, { currentPage: page });
  const button = app.elements.get('switch-direction');
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Switch to RTL');
  assert.equal(app.elements.get('direction-choice').hidden, true);
  assert.equal(app.elements.get('apply').disabled, true);
  button.focus();
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(app.messages[0], { type: 'switch-direction', requestId: 1,
    fileId: 'file-a', scope: 'page', pageId: page.id, direction: 'rtl' });
  assert.deepEqual([title.characters, title.direction, title.align, title.x],
    ['Original', 'rtl', 'right', 150]);
  assert.deepEqual([plain.characters, plain.direction, plain.align], ['Brand', 'rtl', 'center']);
  assert.equal(app.historyEvents.length, 2);
  assert.equal(app.document.activeElement, button);
  assert.equal(button.textContent, 'Switch to LTR');
  assert.equal(app.elements.get('direction-choice').hidden, true);

  const reopened = await ui({ EN: { title: 'Hello' } }, { currentPage: page });
  const select = reopened.elements.get('language');
  assert.equal(reopened.elements.get('switch-direction').textContent, 'Switch to LTR');
  select.value = 'EN';
  select.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([title.characters, title.direction, title.x], ['Hello', 'rtl', 150]);
  reopened.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([title.characters, title.direction, title.align, title.x],
    ['Hello', 'ltr', 'left', 20]);
  assert.equal(select.value, 'EN');
});

test('navigation refreshes the switch and mixed or unknown scopes require an explicit target', async () => {
  const first = directionalPage('ltr');
  const other = directionalPage('rtl');
  const unknown = directionalPage(null);
  const app = await ui(undefined, { currentPage: first.page,
    pages: [first.page, other.page, unknown.page] });
  const button = app.elements.get('switch-direction');
  const choice = app.elements.get('direction-choice');
  const target = app.elements.get('target-direction');
  app.penpot.currentPage = other.page;
  // A click based on the previous page's reply is rejected even before the page event arrives.
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([first.title.direction, other.title.direction], ['ltr', 'rtl']);
  assert.match(app.elements.get('status').textContent, /Page changed/);
  assert.equal(button.textContent, 'Switch to LTR');
  assert.equal(choice.hidden, true);

  app.penpot.currentPage = unknown.page;
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('direction-status').textContent, /Unknown/);
  assert.equal(choice.hidden, false);
  assert.equal(button.disabled, true);
  button.listeners.click();
  assert.equal(app.messages.length, 1, 'the switch requires a target');
  target.value = 'rtl';
  target.listeners.change();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Switch to RTL');
  assert.equal(app.messages.length, 1, 'choosing a target does not write');

  const scope = app.elements.get('scope');
  scope.value = 'file';
  scope.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('direction-status').textContent, /Mixed/);
  assert.equal(choice.hidden, false);
  assert.equal(target.value, '');
  assert.equal(button.disabled, true);
  target.value = 'ltr';
  target.listeners.change();
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.messages.at(-1).scope, 'file');
  assert.equal(other.title.x, 20, 'an initially RTL page mirrors into LTR');
  assert.equal(unknown.title.direction, null);
  assert.match(app.elements.get('status').textContent, /kept their unset direction/);
  assert.equal(button.textContent, 'Switch to RTL');
  assert.equal(choice.hidden, true);
});

test('a partial direction switch reports skipped layers and ignores unrelated replies while busy', async () => {
  const { page, title, plain } = directionalPage('ltr');
  plain.direction = 'mixed';
  const replies = [];
  const app = await ui(undefined, { currentPage: page, holdDirectionReplies: replies });
  const button = app.elements.get('switch-direction');
  const target = app.elements.get('target-direction');
  assert.equal(app.elements.get('direction-choice').hidden, false);
  target.value = 'rtl';
  target.listeners.change();
  button.listeners.click();
  assert.equal(app.elements.get('translation-file').disabled, true);
  assert.equal(target.disabled, true);
  assert.equal(button.disabled, true);
  app.events.message({ source: {}, origin: app.parentOrigin, data: replies[0] });
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { ...replies[0], type: 'localization-result' } });
  assert.equal(button.disabled, true);

  app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[0] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('translation-file').disabled, false);
  assert.equal(plain.direction, 'mixed');
  assert.equal(title.direction, 'rtl');
  assert.match(app.elements.get('status').textContent, /mixed direction or alignment/);
  assert.equal(app.elements.get('status').classList.contains('warning'), true);
  assert.equal(button.textContent, 'Switch to LTR');
  assert.equal(app.elements.get('direction-choice').hidden, true);
});

test('Arabic application updates text direction and reports RTL styling without changing JSON', async () => {
  const pluginData = new Map();
  const layer = { id: 'rtl-layer', name: 'i18n.title', characters: 'Original',
    direction: 'ltr', align: 'left',
    getPluginData: key => pluginData.get(key) || '',
    setPluginData: (key, value) => pluginData.set(key, value) };
  const app = await ui({ ar: { title: 'مرحبا' } }, {
    currentPage: { findShapes: () => [layer] }
  });
  app.elements.get('language').value = 'ar';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.characters, 'مرحبا');
  assert.equal(layer.direction, 'rtl');
  assert.equal(layer.align, 'right');
  assert.match(app.elements.get('status').textContent, /RTL direction or alignment updated/);
  assert.deepEqual(app.messages[0].translations, { ar: { title: 'مرحبا' } });
});

test('durable RTL style recovery is available after reopening while text stays session-only', async () => {
  const pluginData = new Map();
  const layer = { id: 'rtl-reopen-layer', name: 'i18n.title', characters: 'Original',
    direction: 'ltr', align: 'left',
    getPluginData: key => pluginData.get(key) || '',
    setPluginData: (key, value) => pluginData.set(key, value) };
  const currentPage = { findShapes: () => [layer] };
  const first = await ui({ ar: { title: 'مرحبا' } }, { currentPage });
  first.elements.get('language').value = 'ar';
  first.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));

  const reopened = await ui(undefined, { currentPage });
  assert.equal(reopened.elements.get('restore').disabled, false);
  reopened.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(layer.characters, 'مرحبا');
  assert.equal(layer.direction, 'ltr');
  assert.equal(layer.align, 'left');
  assert.match(reopened.elements.get('status').textContent, /Restored RTL styling/);
});

test('RTL text previously applied by language can still switch its LTR layout to RTL', async () => {
  const { page, title, plain } = directionalPage('ltr');
  const findShapes = page.findShapes.bind(page);
  page.findShapes = criteria => findShapes(criteria).filter(shape => shape !== plain);
  const app = await ui({ ar: { title: 'مرحبا' } }, { currentPage: page });
  app.elements.get('language').value = 'ar';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([title.characters, title.direction, title.x], ['مرحبا', 'rtl', 20]);
  assert.match(app.elements.get('direction-status').textContent, /Mixed/);
  const target = app.elements.get('target-direction');
  target.value = 'rtl';
  target.listeners.change();
  app.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([title.characters, title.direction, title.x], ['مرحبا', 'rtl', 150]);
  assert.equal(app.elements.get('switch-direction').textContent, 'Switch to LTR');
});

test('a layout confirmation failure reports partial success and can be recovered after reopening', async () => {
  const { page, title } = directionalPage('ltr');
  let rejectConfirmation = true;
  const setPluginData = title.setPluginData;
  title.setPluginData = (key, value) => {
    if (rejectConfirmation && JSON.parse(value).layout?.active === 'baseline') {
      rejectConfirmation = false;
      throw new Error('SANITIZED final layout metadata failure');
    }
    setPluginData(key, value);
  };
  const app = await ui(undefined, { currentPage: page });
  app.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  app.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual([title.direction, title.x, title.constraintsHorizontal], ['ltr', 20, 'left']);
  assert.match(app.elements.get('status').textContent, /recovery metadata: 1/);
  assert.equal(app.elements.get('status').classList.contains('warning'), true);
  assert.equal(app.elements.get('direction-choice').hidden, false);
  assert.match(title.getPluginData('localization.rtl.v1'), /pending-baseline/);

  const reopened = await ui(undefined, { currentPage: page });
  reopened.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([title.direction, title.x, title.characters], ['ltr', 20, 'Original']);
  assert.equal(reopened.elements.get('restore').disabled, true);
});

test('an incomplete direction switch exposes its retry and completes after metadata is writable', async () => {
  const { page, title } = directionalPage('ltr');
  const setData = title.setPluginData;
  title.setPluginData = () => {};
  const app = await ui(undefined, { currentPage: page });
  const button = app.elements.get('switch-direction');
  const choice = app.elements.get('direction-choice');
  const target = app.elements.get('target-direction');
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('direction-status').textContent, /Conversion incomplete/);
  assert.equal(choice.hidden, false);
  assert.equal(target.value, 'rtl', 'the failed target stays selected for retry');
  assert.equal(button.textContent, 'Switch to RTL');
  assert.equal(button.disabled, false);
  assert.deepEqual([title.direction, title.x], ['ltr', 20]);

  title.setPluginData = setData;
  button.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(app.elements.get('direction-status').textContent, /Direction: RTL/);
  assert.equal(choice.hidden, true);
  assert.equal(button.textContent, 'Switch to LTR');
  assert.equal(button.disabled, false);
  assert.deepEqual([title.direction, title.x], ['rtl', 150]);
});

function createFakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timers.set(id, { fn, runAt: now + delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let next = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.runAt <= target && (!next || entry.runAt < next.entry.runAt)) {
            next = { id, entry };
          }
        }
        if (!next) break;
        now = next.entry.runAt;
        timers.delete(next.id);
        next.entry.fn();
      }
      now = target;
    }
  };
}

test('multi-page file-scoped Apply, Direction Switch, and Restore run zero recovery-status-request scans and update directionContext inline', async () => {
  const timers = createFakeTimers();
  const pages = [directionalPage('ltr'), directionalPage('ltr'), directionalPage('ltr')];
  const app = await ui({ ar: { title: 'مرحبا' } }, {
    currentPage: pages[0].page,
    pages: pages.map(item => item.page),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout
  });
  const directionStatus = app.elements.get('direction-status');
  const statusHistory = [];
  let currentStatusText = directionStatus.textContent;
  Object.defineProperty(directionStatus, 'textContent', {
    get() { return currentStatusText; },
    set(value) { currentStatusText = value; statusHistory.push(value); }
  });

  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  statusHistory.length = 0;
  const recoveryCountAfterScope = app.recoveryRequests.length;

  // 1. File-scoped Arabic Apply updates directionContext to Mixed with zero recovery-status-request scans.
  app.elements.get('language').value = 'ar';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  timers.advance(1000);
  assert.equal(app.recoveryRequests.length, recoveryCountAfterScope);
  assert.equal(directionStatus.textContent, 'Mixed direction.');
  assert.equal(statusHistory.some(text => /Checking direction|Conversion incomplete/.test(text)), false);

  // 2. File-scoped Direction Switch across 3 pages emits zero mid- or post-mutation recovery-status-request scans.
  statusHistory.length = 0;
  app.elements.get('target-direction').value = 'rtl';
  app.elements.get('target-direction').listeners.change();
  app.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  timers.advance(1000);
  assert.equal(app.recoveryRequests.length, recoveryCountAfterScope);
  assert.equal(directionStatus.textContent, 'Direction: RTL');
  assert.equal(app.elements.get('switch-direction').textContent, 'Switch to LTR');
  assert.equal(pages.every(item => item.title.x === 150 && item.title.direction === 'rtl'), true);
  assert.equal(statusHistory.some(text => /Checking direction|Conversion incomplete/.test(text)), false);

  // 3. File-scoped Restore across 3 pages emits zero mid- or post-mutation recovery-status-request scans.
  statusHistory.length = 0;
  app.elements.get('restore').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  timers.advance(1000);
  assert.equal(app.recoveryRequests.length, recoveryCountAfterScope);
  assert.equal(directionStatus.textContent, 'Direction: LTR');
  assert.equal(app.elements.get('switch-direction').textContent, 'Switch to RTL');
  assert.equal(app.elements.get('restore').disabled, true);
  assert.equal(pages.every(item => item.title.x === 20 && item.title.direction === 'ltr'), true);
  assert.equal(statusHistory.some(text => /Checking direction|Conversion incomplete/.test(text)), false);
});

test('UI ignores design-context-changed while mutating and falls back to recovery-status-request on context drift or error', async () => {
  const applyReplies = [];
  const { page } = directionalPage('ltr');
  const app = await ui({ EN: { title: 'Hello' } }, {
    currentPage: page,
    holdApplyReplies: applyReplies
  });
  const countBefore = app.recoveryRequests.length;
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(applyReplies.length, 1);

  // Mid-mutation context-changed notifications are ignored while busy.
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { type: 'design-context-changed', reason: 'navigation' } });
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { type: 'design-context-changed', reason: 'contentsave' } });
  assert.equal(app.recoveryRequests.length, countBefore);

  // A null direction snapshot (context drifted during async mutation) triggers a resync scan.
  app.events.message({
    source: app.parent,
    origin: app.parentOrigin,
    data: { ...applyReplies[0], scopeDirection: null, pageId: null }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.recoveryRequests.length, countBefore + 1);
  assert.equal(app.elements.get('direction-status').textContent, 'Direction: LTR');
  assert.doesNotMatch(app.elements.get('status').textContent, /Invalid localization result/);

  // A design-context-changed arriving during an import with no retained language refreshes after load.
  let finishImport;
  const countBeforeImport = app.recoveryRequests.length;
  const pendingImport = importFile(app, '{}', {
    arrayBuffer: () => new Promise(resolve => { finishImport = resolve; })
  });
  await new Promise(resolve => setImmediate(resolve));
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { type: 'design-context-changed', reason: 'navigation' } });
  assert.equal(app.recoveryRequests.length, countBeforeImport);
  finishImport(new TextEncoder().encode('{"FR":{"title":"Bonjour"}}').buffer);
  await pendingImport;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.recoveryRequests.length, countBeforeImport + 1);
});

test('rapid contentsave and pagechange bursts are coalesced without interrupting direction controls', async () => {
  const timers = createFakeTimers();
  const recoveryReplies = [];
  const first = directionalPage('ltr');
  const second = directionalPage('rtl');
  const unknown = directionalPage(null);
  const app = await ui(undefined, {
    currentPage: unknown.page,
    pages: [unknown.page, first.page, second.page],
    holdRecoveryReplies: recoveryReplies,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout
  });
  // Complete initial load recovery check.
  assert.equal(recoveryReplies.length, 1);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: recoveryReplies[0] });
  const target = app.elements.get('target-direction');
  const button = app.elements.get('switch-direction');
  const directionStatus = app.elements.get('direction-status');
  assert.equal(directionStatus.textContent, 'Unknown direction.');
  target.value = 'rtl';
  target.listeners.change();
  assert.equal(target.disabled, false);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Switch to RTL');

  // Rapid contentsave burst debounces to a single background refresh without disabling controls or flashing.
  const countBeforeSave = app.recoveryRequests.length;
  app.penpotEvents.contentsave();
  timers.advance(100);
  app.penpotEvents.contentsave();
  timers.advance(100);
  app.penpotEvents.contentsave();
  assert.equal(app.recoveryRequests.length, countBeforeSave);
  timers.advance(250);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.recoveryRequests.length, countBeforeSave + 1);
  assert.equal(target.disabled, false, 'background refresh must not disable direction select');
  assert.equal(target.value, 'rtl', 'background refresh must preserve active target choice');
  assert.equal(button.disabled, false, 'background refresh must not disable switch button');
  assert.equal(directionStatus.textContent, 'Unknown direction.', 'must not flash Checking direction…');

  // Additional background notifications arriving while a recovery check is in flight coalesce into one follow-up.
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { type: 'design-context-changed', reason: 'contentsave' } });
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: { type: 'design-context-changed', reason: 'contentsave' } });
  assert.equal(app.recoveryRequests.length, countBeforeSave + 1);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: recoveryReplies[1] });
  assert.equal(app.recoveryRequests.length, countBeforeSave + 2);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: recoveryReplies[2] });
  assert.equal(target.value, 'rtl');
  assert.equal(button.disabled, false);

  // Rapid pagechange burst coalesces without flashing or disabling controls while in flight.
  const countBeforeNav = app.recoveryRequests.length;
  app.penpot.currentPage = first.page;
  app.penpot.currentPage = second.page;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.recoveryRequests.length, countBeforeNav + 1);
  assert.equal(directionStatus.textContent, 'Unknown direction.');
  assert.equal(button.disabled, false);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: recoveryReplies.at(-1) });
  assert.equal(directionStatus.textContent, 'Direction: RTL');
  assert.equal(button.textContent, 'Switch to LTR');

  // Further rapid pagechange events during cooldown coalesce into one trailing refresh.
  timers.advance(20);
  app.penpot.currentPage = unknown.page;
  timers.advance(20);
  app.penpot.currentPage = first.page;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.recoveryRequests.length, countBeforeNav + 1);
  timers.advance(60);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.recoveryRequests.length, countBeforeNav + 2);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: recoveryReplies.at(-1) });
  assert.equal(directionStatus.textContent, 'Direction: LTR');
  assert.equal(button.textContent, 'Switch to RTL');
});

test('importing after a failed startup load rejects cleanly without half-loaded state', async () => {
  // Case 1: Startup saved-import-request transport failure leaves fileId null.
  const transportFailed = await ui(undefined, { failStorageSend: 'load' });
  let reads = 0;
  await importFile(transportFailed, '{"EN":{"title":"Hello"}}', {
    arrayBuffer() { reads++; return new TextEncoder().encode('{"EN":{"title":"Hello"}}').buffer; }
  });
  assert.equal(reads, 0, 'file is not read when startup file identity is missing');
  assert.equal(transportFailed.contextRequests.length, 0);
  assert.equal(transportFailed.storageRequests.length, 0);
  assert.equal(transportFailed.messages.length, 0);
  assert.equal(transportFailed.elements.get('language').disabled, true);
  assert.equal(transportFailed.elements.get('source').textContent, 'Source: no file selected');
  assert.equal(transportFailed.elements.get('translation-file').value, '');
  assert.equal(transportFailed.elements.get('apply').disabled, true);
  assert.equal(transportFailed.elements.get('restore').disabled, true);
  assert.equal(transportFailed.elements.get('forget').disabled, true);
  assert.equal(transportFailed.elements.get('choose-file').disabled, false);
  assert.match(transportFailed.elements.get('status').textContent,
    /Cannot import translations:.*reopen the plugin/i);
  assert.equal(transportFailed.elements.get('status').classList.contains('error'), true);

  // Case 2: Startup load received a reply without a valid fileId (e.g. malformed or no open file).
  const replies = [];
  const noFileId = await ui(undefined, { holdReplies: replies });
  noFileId.events.message({
    source: noFileId.parent,
    origin: noFileId.parentOrigin,
    data: { type: 'saved-import-result', requestId: replies[0].requestId, action: 'load',
      protocolVersion: 1, ok: false,
      error: 'Open the intended design file and reopen the plugin.' }
  });
  let secondReads = 0;
  await importFile(noFileId, '{"EN":{"title":"Hello"}}', {
    arrayBuffer() { secondReads++; return new TextEncoder().encode('{"EN":{"title":"Hello"}}').buffer; }
  });
  assert.equal(secondReads, 0);
  assert.equal(noFileId.contextRequests.length, 0);
  assert.equal(noFileId.storageRequests.length, 1, 'only the initial load request was sent');
  assert.equal(noFileId.elements.get('language').disabled, true);
  assert.equal(noFileId.elements.get('source').textContent, 'Source: no file selected');
  assert.equal(noFileId.elements.get('apply').disabled, true);
  assert.equal(noFileId.elements.get('forget').disabled, true);
  assert.match(noFileId.elements.get('status').textContent,
    /Cannot import translations:.*reopen the plugin/i);
  assert.equal(noFileId.elements.get('status').classList.contains('error'), true);
});

test('UI direction controls infer explicit direction despite unset layers, empty pages, and text-free mirrored boards', async () => {
  // LTR page with an extra unset-direction text layer shows Direction: LTR and Switch to RTL.
  const { page: ltrWithUnset } = directionalPage('ltr');
  const unsetData = new Map();
  const unsetLayer = { id: 'unset', name: 'UntaggedUnset', characters: 'Note',
    direction: null, align: 'left',
    getPluginData: key => unsetData.get(key) || '',
    setPluginData: (key, value) => unsetData.set(key, value) };
  const baseFind = ltrWithUnset.findShapes.bind(ltrWithUnset);
  ltrWithUnset.findShapes = criteria => criteria?.type === 'board'
    ? baseFind(criteria) : [...baseFind(criteria), unsetLayer];
  const emptyCoverPage = { findShapes: () => [] };

  const app = await ui(undefined, { currentPage: ltrWithUnset,
    pages: [ltrWithUnset, emptyCoverPage] });
  assert.equal(app.elements.get('direction-status').textContent, 'Direction: LTR');
  assert.equal(app.elements.get('direction-choice').hidden, true);
  assert.equal(app.elements.get('switch-direction').textContent, 'Switch to RTL');

  // File scope with an LTR page and an empty cover page also infers Direction: LTR.
  const scope = app.elements.get('scope');
  scope.value = 'file';
  scope.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('direction-status').textContent, 'Direction: LTR');
  assert.equal(app.elements.get('direction-choice').hidden, true);
  assert.equal(app.elements.get('switch-direction').textContent, 'Switch to RTL');

  // Text-free board with mirrored RTL layout metadata infers Direction: RTL and Switch to LTR.
  const boardRoot = { id: 'board-root' };
  const shapeData = new Map();
  const board = { id: 'mirrored-board', x: 0, width: 200, parent: boardRoot,
    getPluginData: () => '', setPluginData: () => {} };
  const rect = { id: 'mirrored-rect', x: 150, width: 30, constraintsHorizontal: 'right',
    parent: board,
    getPluginData: key => shapeData.get(key) || '',
    setPluginData: (key, value) => shapeData.set(key, value) };
  rect.setPluginData('localization.rtl.v1', JSON.stringify({
    version: 1,
    layout: {
      active: 'rtl',
      baselineDirection: 'ltr',
      parentId: board.id,
      baseline: { parentOffsetX: 20, constraintsHorizontal: 'left' },
      rtlTarget: { parentOffsetX: 150, constraintsHorizontal: 'right' },
      lastWritten: { parentOffsetX: 150, constraintsHorizontal: 'right' }
    }
  }));
  board.children = [rect];
  const mirroredOnlyPage = { root: boardRoot, findShapes(criteria) {
    if (!criteria) return [board, rect];
    return criteria.type === 'board' ? [board] : [];
  }, getShapeById(id) { return [board, rect].find(shape => shape.id === id) || null; } };

  const mirroredApp = await ui(undefined, { currentPage: mirroredOnlyPage });
  assert.equal(mirroredApp.elements.get('direction-status').textContent, 'Direction: RTL');
  assert.equal(mirroredApp.elements.get('direction-choice').hidden, true);
  assert.equal(mirroredApp.elements.get('switch-direction').textContent, 'Switch to LTR');
});

test('UI language switching honors BCP-47 script subtag precedence and ignores private-use tags', async () => {
  const pluginData = new Map();
  const layer = { id: 'bcp47-layer', name: 'i18n.title', characters: 'Original',
    direction: 'ltr', align: 'left',
    getPluginData: key => pluginData.get(key) || '',
    setPluginData: (key, value) => pluginData.set(key, value) };
  const app = await ui({
    'ar-Latn': { title: 'Marhaba' },
    'en-Arab': { title: 'هيلو' },
    'en-x-arab': { title: 'Hello' }
  }, { currentPage: { findShapes: () => [layer] } });
  const select = app.elements.get('language');

  select.value = 'ar-Latn';
  select.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([layer.characters, layer.direction, layer.align], ['Marhaba', 'ltr', 'left']);
  assert.doesNotMatch(app.elements.get('status').textContent, /RTL direction or alignment updated/);

  select.value = 'en-Arab';
  select.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([layer.characters, layer.direction, layer.align], ['هيلو', 'rtl', 'right']);
  assert.match(app.elements.get('status').textContent, /RTL direction or alignment updated/);

  select.value = 'en-x-arab';
  select.listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([layer.characters, layer.direction, layer.align], ['Hello', 'ltr', 'left']);
});

test('HTML preserves file button accessible name, limits live regions, and styles target-direction consistently', async () => {
  assert.doesNotMatch(html, /<label\b[^>]*\bfor="choose-file"/);
  assert.match(html, /<h2>Translation JSON<\/h2>/);
  assert.match(html, /<button id="choose-file"[^>]*>Choose JSON file…<\/button>/);

  const selectControls = html.match(/<div class="select-control">[\s\S]*?<\/div>/g) || [];
  assert.equal(selectControls.length, 3, 'scope, language, and target-direction share .select-control');
  for (const id of ['scope', 'language', 'target-direction']) {
    const control = selectControls.find(block => block.includes(`id="${id}"`));
    assert.ok(control, `expected #${id} inside .select-control`);
    assert.match(control, /<svg\b[^>]*aria-hidden="true"[^>]*focusable="false"/);
  }

  const liveRegionIds = Array.from(
    html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*(?:role="status"|aria-live=)[^>]*>/g),
    match => match[1]
  );
  assert.deepEqual(liveRegionIds, ['remember-status', 'status']);
  assert.doesNotMatch(html, /<[^>]*\bid="source"[^>]*(?:role="status"|aria-live=)/);
  assert.doesNotMatch(html, /<[^>]*\bid="direction-status"[^>]*(?:role="status"|aria-live=)/);
  assert.match(html, /<button id="forget"[^>]*aria-describedby="remember-status"/);
  assert.match(html, /<button id="forget-all"[^>]*aria-describedby="remember-status"/);

  const app = await ui();
  assert.equal(app.elements.get('choose-file').textContent, 'Choose JSON file…');
  await importFile(app, '{"EN":{}}');
  assert.equal(app.elements.get('choose-file').textContent, 'Replace or reload JSON…');
  app.elements.get('forget').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('choose-file').textContent, 'Choose JSON file…');
});

test('realistic mock focus ignores disabled or hidden controls and full Restore moves focus to an enabled control', async () => {
  const layer = { name: 'i18n.title', characters: 'Original' };
  const page = { findShapes: () => [layer] };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage: page });
  const applyButton = app.elements.get('apply');
  const restoreButton = app.elements.get('restore');

  // Disabled or hidden controls cannot receive focus.
  assert.equal(restoreButton.disabled, true);
  restoreButton.focus();
  assert.equal(app.document.activeElement, null);
  assert.equal(app.elements.get('translation-file').hidden, true);
  app.elements.get('translation-file').focus();
  assert.equal(app.document.activeElement, null);

  // Full Restore with an active dictionary disables #restore and falls back to #apply.
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restoreButton.disabled, false);
  restoreButton.focus();
  assert.equal(app.document.activeElement, restoreButton);
  restoreButton.listeners.click();
  assert.equal(app.document.activeElement, null, 'disabling the focused button clears focus while busy');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restoreButton.disabled, true);
  assert.equal(applyButton.disabled, false);
  assert.equal(app.document.activeElement, applyButton);

  // Partial Restore leaves #restore enabled and keeps focus on #restore.
  app.elements.get('apply').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  layer.characters = 'Manual edit';
  restoreButton.focus();
  restoreButton.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restoreButton.disabled, false);
  assert.equal(app.document.activeElement, restoreButton);

  // Full Restore without a dictionary falls back to #switch-direction when direction is known.
  const dir = directionalPage('ltr');
  const dirApp = await ui(undefined, { currentPage: dir.page });
  const dirSwitch = dirApp.elements.get('switch-direction');
  const dirRestore = dirApp.elements.get('restore');
  dirSwitch.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dirRestore.disabled, false);
  assert.equal(dirApp.elements.get('apply').disabled, true);
  dirRestore.focus();
  assert.equal(dirApp.document.activeElement, dirRestore);
  dirRestore.listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dirRestore.disabled, true);
  assert.equal(dirSwitch.disabled, false);
  assert.equal(dirApp.document.activeElement, dirSwitch);

  // Full Restore without a dictionary falls back to #target-direction when direction is unknown.
  const replies = [];
  const fallbackApp = await ui(undefined, { currentPage: dir.page, holdRestoreReplies: replies });
  fallbackApp.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  const fbRestore = fallbackApp.elements.get('restore');
  fbRestore.focus();
  fbRestore.listeners.click();
  assert.equal(replies.length, 1);
  fallbackApp.events.message({
    source: fallbackApp.parent,
    origin: fallbackApp.parentOrigin,
    data: { ...replies[0], restoreAvailable: false, scopeDirection: 'unknown', pageId: dir.page.id }
  });
  assert.equal(fbRestore.disabled, true);
  assert.equal(fallbackApp.elements.get('switch-direction').disabled, true);
  assert.equal(fallbackApp.elements.get('target-direction').disabled, false);
  assert.equal(fallbackApp.document.activeElement, fallbackApp.elements.get('target-direction'));

  // Hiding #direction-choice blurs #target-direction and prevents focusing it.
  fallbackApp.elements.get('direction-choice').hidden = true;
  assert.equal(fallbackApp.document.activeElement, null);
  fallbackApp.elements.get('target-direction').focus();
  assert.equal(fallbackApp.document.activeElement, null);

  // Full Restore without a dictionary falls back to #scope when direction controls are unavailable.
  const scopeReplies = [];
  const recoveryReplies = [];
  const scopeFallbackApp = await ui(undefined, {
    currentPage: dir.page,
    holdRestoreReplies: scopeReplies,
    holdRecoveryReplies: recoveryReplies
  });
  // Deliver startup recovery so direction switch is enabled.
  scopeFallbackApp.events.message({ source: scopeFallbackApp.parent, origin: scopeFallbackApp.parentOrigin, data: recoveryReplies.shift() });
  scopeFallbackApp.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  const sfRestore = scopeFallbackApp.elements.get('restore');
  sfRestore.focus();
  sfRestore.listeners.click();
  assert.equal(scopeReplies.length, 1);
  scopeFallbackApp.events.message({
    source: scopeFallbackApp.parent,
    origin: scopeFallbackApp.parentOrigin,
    data: { ...scopeReplies[0], restoreAvailable: false, scopeDirection: null, pageId: null }
  });
  assert.equal(sfRestore.disabled, true);
  assert.equal(scopeFallbackApp.elements.get('apply').disabled, true);
  assert.equal(scopeFallbackApp.elements.get('switch-direction').disabled, true);
  assert.equal(scopeFallbackApp.elements.get('target-direction').disabled, true);
  assert.equal(scopeFallbackApp.document.activeElement, scopeFallbackApp.elements.get('scope'));
});

test('UI truncates oversized invalid language codes and keys in #status without breaking short codes or surrogates', async () => {
  const app = await ui({ EN: { greeting: 'Hello' } });
  const status = app.elements.get('status');

  // Oversized invalid language code is truncated to 40 characters + ellipsis.
  const longCode = `bad_${'x'.repeat(120)}`;
  await importFile(app, JSON.stringify({ [longCode]: { greeting: 'Hi' } }));
  assert.equal(status.classList.contains('error'), true);
  assert.match(status.textContent, new RegExp(`Invalid language code: bad_${'x'.repeat(36)}…\\. Use codes`));
  assert.equal(status.textContent.includes(longCode), false);

  // Oversized key with an invalid value is truncated to 40 characters + ellipsis.
  const longKey = `section.${'k'.repeat(80)}`;
  await importFile(app, JSON.stringify({ EN: { [longKey]: 42 } }));
  assert.equal(status.classList.contains('error'), true);
  assert.match(status.textContent, new RegExp(`EN\\.section\\.${'k'.repeat(32)}… must be a string`));
  assert.equal(status.textContent.includes(longKey), false);

  // Surrogate-pair characters are truncated on code-point boundaries without lone surrogates.
  const emojiCode = '🌍'.repeat(50);
  await importFile(app, JSON.stringify({ [emojiCode]: { greeting: 'Hi' } }));
  assert.equal(status.classList.contains('error'), true);
  assert.ok(status.textContent.includes(`Invalid language code: ${'🌍'.repeat(40)}….`));
  assert.equal(status.textContent.isWellFormed(), true);

  // Short invalid language code is displayed verbatim without an ellipsis.
  await importFile(app, JSON.stringify({ '123_bad': { greeting: 'Hi' } }));
  assert.equal(status.classList.contains('error'), true);
  assert.ok(status.textContent.includes('Invalid language code: 123_bad.'));
  assert.equal(status.textContent.includes('123_bad…'), false);

  // Failed imports leave the previous valid dictionary intact.
  assert.equal(app.elements.get('language').children.length, 2);
});

test('shipped plugin/ui.js runs in strict mode without leaking top-level globals', () => {
  const uiCode = readFileSync(path.join(pluginDirectory, scriptSource), 'utf8');
  const elements = new Map();
  for (const id of ['language', 'scope', 'status', 'translation-file', 'choose-file', 'source',
    'apply', 'restore', 'forget', 'forget-all', 'remember-status', 'switch-direction',
    'target-direction', 'direction-choice', 'direction-status']) {
    elements.set(id, {
      value: id === 'scope' ? defaultScope : '',
      disabled: false,
      hidden: false,
      textContent: '',
      files: [],
      children: [],
      replaceChildren(...items) { this.children = items; },
      classList: { toggle() {}, contains() { return false; } },
      listeners: {},
      addEventListener(name, fn) { this.listeners[name] = fn; }
    });
  }
  const parent = { postMessage() {} };
  const unrefTimeout = (fn, delay) => {
    const timer = setTimeout(fn, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return timer;
  };
  const initialGlobals = {
    document: { activeElement: null, getElementById: id => elements.get(id) },
    parent,
    window: { parent, addEventListener() {} },
    URL,
    Option: function(text, value) { this.text = text; this.value = value; this.disabled = false; },
    TextEncoder,
    TextDecoder,
    setTimeout: unrefTimeout,
    clearTimeout
  };
  const expectedKeys = Object.getOwnPropertyNames(initialGlobals).sort();
  const context = vm.createContext(initialGlobals);
  vm.runInContext(uiCode, context, { filename: scriptSource });
  assert.deepEqual(Object.getOwnPropertyNames(context).sort(), expectedKeys);
  assert.equal(context.translations, undefined);
  assert.equal(context.validateDictionary, undefined);
  assert.equal(context.setStatus, undefined);
  assert.equal(context.languageNames, undefined);

  // Strict mode turns non-writable property assignments into thrown TypeErrors instead of silent no-ops.
  const frozenRemember = {
    disabled: false,
    hidden: false,
    classList: { toggle() {}, contains() { return false; } },
    addEventListener() {}
  };
  Object.defineProperty(frozenRemember, 'textContent', { value: '', writable: false, enumerable: true });
  elements.set('remember-status', frozenRemember);
  const strictContext = vm.createContext({
    document: { activeElement: null, getElementById: id => elements.get(id) },
    parent,
    window: { parent, addEventListener() {} },
    URL,
    Option: function(text, value) { this.text = text; this.value = value; this.disabled = false; },
    TextEncoder,
    TextDecoder,
    setTimeout: unrefTimeout,
    clearTimeout
  });
  assert.throws(
    () => vm.runInContext(uiCode, strictContext, { filename: scriptSource }),
    { name: 'TypeError', message: /read only property/ }
  );
});

test('all 10 built-in RTL base language codes display readable English names', async () => {
  const expected = [
    ['ar', 'Arabic (ar)'],
    ['ckb', 'Central Kurdish (ckb)'],
    ['ckb-IQ', 'Central Kurdish (ckb-IQ)'],
    ['dv', 'Divehi (dv)'],
    ['fa', 'Persian (fa)'],
    ['he', 'Hebrew (he)'],
    ['ps', 'Pashto (ps)'],
    ['sd', 'Sindhi (sd)'],
    ['ug', 'Uyghur (ug)'],
    ['ug-Arab', 'Uyghur (ug-Arab)'],
    ['ur', 'Urdu (ur)'],
    ['yi', 'Yiddish (yi)']
  ];
  const data = Object.fromEntries(expected.map(([code]) => [code, { title: code }]));
  const app = await ui(data);
  const options = app.elements.get('language').children.slice(1).map(option => [option.value, option.text]);
  assert.deepEqual(options, expected);

  // Every built-in RTL base code in src/direction.js has a human-readable English display name.
  const directionSource = readFileSync(path.join(__dirname, '..', 'src', 'direction.js'), 'utf8');
  const match = directionSource.match(/const RTL_BASE_LANGUAGES = new Set\(\[([^\]]+)\]\)/);
  assert.ok(match, 'RTL_BASE_LANGUAGES should be declared in src/direction.js');
  const baseCodes = Array.from(match[1].matchAll(/"([a-z]+)"/g), m => m[1]);
  assert.equal(baseCodes.length, 10);
  const labelsByCode = new Map(options);
  for (const code of baseCodes) {
    const label = labelsByCode.get(code);
    assert.ok(label && label !== code && label.endsWith(` (${code})`),
      `Expected readable English name for built-in RTL code ${code}, got ${label}`);
  }
});

test('import errors render with clean single punctuation without double periods', async () => {
  const app = await ui();
  const status = app.elements.get('status');

  // Validation error already ending with a period does not get a second period.
  await importFile(app, '{}', { size: 1024 * 1024 + 1,
    arrayBuffer: () => { throw new Error('must not read'); } });
  assert.equal(
    status.textContent,
    'Cannot import translations: Translation JSON exceeds the 1 MiB limit. Choose another JSON file to continue.'
  );
  assert.equal(status.textContent.includes('..'), false);

  await importFile(app, '{"EN":[]}');
  assert.equal(
    status.textContent,
    'Cannot import translations: EN must contain a flat object of translation strings. Choose another JSON file to continue.'
  );
  assert.equal(status.textContent.includes('..'), false);

  // Unpunctuated errors (such as browser read errors and JSON SyntaxErrors) receive a single period.
  await importFile(app, '{}', { arrayBuffer: async () => { throw new Error('Cannot read file'); } });
  assert.equal(
    status.textContent,
    'Cannot import translations: Cannot read file. Choose another JSON file to continue.'
  );
  assert.equal(status.textContent.includes('..'), false);

  await importFile(app, '{');
  assert.match(status.textContent, /^Cannot import translations: .+\. Choose another JSON file to continue\.$/);
  assert.equal(status.textContent.includes('..'), false);

  // Follow-up text when a previous dictionary is already loaded also renders cleanly.
  await importFile(app, '{"EN":{"title":"Hello"}}');
  await importFile(app, new Uint8Array([0xff, 0xfe]));
  assert.equal(
    status.textContent,
    'Cannot import translations: Translation JSON must use valid UTF-8. Previous translations are still available.'
  );
  assert.equal(status.textContent.includes('..'), false);
});

test('busy checks use isBusy() consistently and block handlers during pending context requests', async () => {
  const uiCode = readFileSync(path.join(pluginDirectory, scriptSource), 'utf8');
  assert.equal(uiCode.includes('loading || pendingApply || pendingRestore'), false);

  const contextReplies = [];
  const layer = { id: 'layer-1', name: 'i18n.title', characters: 'Before', direction: 'ltr', textAlign: 'left' };
  const app = await ui(undefined, {
    currentPage: { id: 'page-1', findShapes: () => [layer] },
    holdContextReplies: contextReplies
  });

  // Load an initial dictionary by resolving its context request, then apply so restore is available.
  const firstImport = importFile(app, '{"EN":{"title":"Hello"},"ES":{"title":"Hola"}}');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contextReplies.length, 1);
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: contextReplies.shift() });
  await firstImport;
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));

  const messagesBefore = app.messages.length;
  const storageBefore = app.storageRequests.length;
  const recoveryBefore = app.recoveryRequests.length;

  // Start a second import whose design-context-request stays pending.
  const secondImport = importFile(app, '{"FR":{"title":"Bonjour"}}');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contextReplies.length, 1);

  // All interactive handlers should be blocked while busy (loading + pendingContext).
  const chooseClicksBefore = app.elements.get('translation-file').clicks;
  app.elements.get('choose-file').listeners.click();
  assert.equal(app.elements.get('translation-file').clicks, chooseClicksBefore);

  app.elements.get('language').value = 'ES';
  app.elements.get('language').listeners.change();
  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  app.elements.get('forget').listeners.click();
  app.elements.get('apply').listeners.click();
  app.elements.get('restore').listeners.click();
  app.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(app.messages.length, messagesBefore);
  assert.equal(app.storageRequests.length, storageBefore);
  assert.equal(app.recoveryRequests.length, recoveryBefore);

  // Release the held context reply so the second import completes cleanly.
  app.events.message({ source: app.parent, origin: app.parentOrigin, data: contextReplies.shift() });
  await secondImport;
  assert.deepEqual(app.elements.get('language').children.map(option => option.value), ['', 'FR']);
});

test('saved-import loading parses and encodes JSON once on the UI side and reuses TextEncoder and TextDecoder', async () => {
  let encoderCreations = 0;
  let encodeCalls = 0;
  class CountingTextEncoder {
    constructor() {
      encoderCreations++;
      this._encoder = new TextEncoder();
    }
    encode(input) {
      encodeCalls++;
      return this._encoder.encode(input);
    }
  }
  let decoderCreations = 0;
  let decodeCalls = 0;
  class CountingTextDecoder {
    constructor(label, options) {
      decoderCreations++;
      this._decoder = new TextDecoder(label, options);
    }
    decode(input) {
      decodeCalls++;
      return this._decoder.decode(input);
    }
  }
  let jsonParseCalls = 0;
  const savedRecord = {
    version: 1,
    name: 'saved.json',
    text: JSON.stringify({ EN: { title: 'Hello' }, ckb: { title: 'سڵاو' } }),
    language: 'ckb'
  };
  const storage = new Map([['localization.saved-import.v1:file-a', JSON.stringify(savedRecord)]]);

  const app = await ui(undefined, {
    storage,
    uiTextEncoder: CountingTextEncoder,
    uiTextDecoder: CountingTextDecoder,
    beforeUiRun(context) {
      const vmJson = vm.runInContext('JSON', context);
      const originalParse = vmJson.parse;
      vmJson.parse = (...args) => {
        jsonParseCalls++;
        return originalParse.apply(vmJson, args);
      };
    }
  });

  assert.equal(encoderCreations, 1);
  assert.equal(decoderCreations, 1);
  assert.equal(encodeCalls, 1, 'saved-import loading should encode JSON text only once');
  assert.equal(jsonParseCalls, 0, 'compact v2 saved-import loading avoids redundant UI JSON.parse');
  assert.equal(decodeCalls, 0);
  assert.equal(app.elements.get('language').value, 'ckb');
  assert.deepEqual(
    app.elements.get('language').children.slice(1).map(option => [option.value, option.text]),
    [['EN', 'English (EN)'], ['ckb', 'Central Kurdish (ckb)']]
  );
  // Legacy v1 entry in storage is compacted to v2 on load.
  const compacted = JSON.parse(storage.get('localization.saved-import.v1:file-a'));
  assert.equal(compacted.version, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(compacted, 'text'), false);

  // Subsequent imports (including recovery after a fatal UTF-8 decode error) reuse the same instances.
  await importFile(app, new Uint8Array([0xff, 0xfe]));
  assert.match(app.elements.get('status').textContent, /valid UTF-8/);
  assert.equal(encoderCreations, 1);
  assert.equal(decoderCreations, 1);
  assert.equal(decodeCalls, 1);

  await importFile(app, '\uFEFF{"DE":{"title":"Hallo"}}');
  assert.equal(encoderCreations, 1);
  assert.equal(decoderCreations, 1);
  assert.equal(decodeCalls, 2);
  assert.equal(encodeCalls, 2);
  assert.equal(jsonParseCalls, 1);
  assert.deepEqual(
    app.elements.get('language').children.slice(1).map(option => [option.value, option.text]),
    [['DE', 'German (DE)']]
  );
});

test('UI and adapter translation validation limits stay aligned', () => {
  const extractLimits = (source, label) => {
    const match = source.match(/const TRANSLATION_LIMITS = (\{[\s\S]*?\});/);
    assert.ok(match, `TRANSLATION_LIMITS should be declared in ${label}`);
    const limits = vm.runInNewContext(`(${match[1]})`);
    return {
      ...limits,
      languageCodePattern: limits.languageCodePattern.toString()
    };
  };
  const uiSource = readFileSync(path.join(pluginDirectory, scriptSource), 'utf8');
  const adapterSource = readFileSync(
    path.join(__dirname, '..', 'src', 'translation-validation.js'),
    'utf8'
  );
  assert.deepEqual(
    extractLimits(uiSource, 'plugin/ui.js'),
    extractLimits(adapterSource, 'src/translation-validation.js')
  );
});

test('UI reports skipped main-component text layers on Apply and direction switch and rejects missing mainComponentSkipped', async () => {
  const copyData = new Map();
  const mainData = new Map();
  const copyLayer = { id: 'copy-layer', name: 'i18n.title', characters: 'Copy',
    direction: 'ltr', align: 'left',
    getPluginData: key => copyData.get(key) || '',
    setPluginData: (key, value) => copyData.set(key, value),
    isComponentInstance: () => true, isComponentMainInstance: () => false };
  const mainLayer = { id: 'main-layer', name: 'i18n.title', characters: 'Master',
    direction: 'ltr', align: 'left',
    getPluginData: key => mainData.get(key) || '',
    setPluginData: (key, value) => mainData.set(key, value),
    isComponentInstance: () => true, isComponentMainInstance: () => true };
  const currentPage = { findShapes: () => [copyLayer, mainLayer] };
  const app = await ui({ EN: { title: 'Hello' } }, { currentPage });

  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(copyLayer.characters, 'Hello');
  assert.equal(mainLayer.characters, 'Master');
  assert.equal(mainData.size, 0);
  assert.match(app.elements.get('status').textContent,
    /1 tagged text layer\(s\) inside main component\(s\) were left unchanged/);
  assert.equal(app.elements.get('status').classList.contains('warning'), true);

  app.elements.get('switch-direction').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(copyLayer.direction, 'rtl');
  assert.equal(mainLayer.direction, 'ltr');
  assert.equal(mainData.size, 0);
  assert.match(app.elements.get('status').textContent,
    /1 text layer\(s\) inside main component\(s\) were left unchanged/);
  assert.equal(app.elements.get('status').classList.contains('warning'), true);

  // Malformed reply missing mainComponentSkipped is rejected and restores busy state.
  const replies = [];
  const held = await ui(dictionary, { holdApplyReplies: replies });
  held.elements.get('language').value = 'ES';
  held.elements.get('language').listeners.change();
  const malformed = { ...replies[0] };
  delete malformed.mainComponentSkipped;
  held.events.message({ source: held.parent, origin: held.parentOrigin, data: malformed });
  assert.equal(held.elements.get('status').textContent,
    'Invalid localization result. Check the design before retrying.');
  assert.equal(held.elements.get('status').classList.contains('error'), true);
  assert.equal(held.elements.get('language').disabled, false);
});

test('standalone top-level execution is rejected with a clear status and never posts to self', async () => {
  const app = await ui(undefined, { standalone: true });
  assert.equal(app.window.parent, app.window);
  assert.equal(app.postedMessages.length, 0);
  assert.match(app.elements.get('status').textContent, /Open this plugin inside Penpot/i);
  assert.equal(app.elements.get('status').classList.contains('error'), true);
  assert.doesNotMatch(app.elements.get('remember-status').textContent, /Loading/);
  assert.equal(app.elements.get('direction-status').textContent, 'Direction is unavailable.');
  for (const id of ['translation-file', 'choose-file', 'language', 'scope', 'apply',
    'restore', 'forget', 'forget-all', 'switch-direction', 'target-direction']) {
    assert.equal(app.elements.get(id).disabled, true, `${id} should be disabled standalone`);
  }

  // Attempting to trigger handlers or deliver messages in standalone mode does nothing.
  app.elements.get('choose-file').listeners.click();
  assert.equal(app.elements.get('translation-file').clicks, 0);
  app.elements.get('scope').listeners.change();
  await importFile(app, '{"EN":{"title":"Secret"}}');
  app.events.message({
    source: app.window,
    origin: 'https://design.penpot.app',
    data: { type: 'saved-import-result', requestId: 1, action: 'load', ok: true, fileId: 'file-a', record: null }
  });
  assert.equal(app.postedMessages.length, 0);
  assert.equal(app.elements.get('translation-file').disabled, true);
});

test('UI pins valid parentOrigin from first accepted reply and targets all subsequent postMessage calls to it', async () => {
  for (const allowedOrigin of [
    'https://design.penpot.app',
    'https://penpot.internal.example:8443',
    'http://localhost:3449',
    'http://127.0.0.1:3449',
    'http://[::1]:3449'
  ]) {
    const layer = { id: 'layer-1', name: 'i18n.title', characters: 'Original', direction: 'ltr', align: 'left' };
    const app = await ui(undefined, {
      parentOrigin: allowedOrigin,
      currentPage: { id: 'page-1', findShapes: () => [layer] }
    });
    await importFile(app, '{"EN":{"title":"Hello"},"AR":{"title":"مرحبا"}}');
    app.elements.get('language').value = 'EN';
    app.elements.get('language').listeners.change();
    await new Promise(resolve => setImmediate(resolve));
    app.elements.get('switch-direction').listeners.click();
    await new Promise(resolve => setImmediate(resolve));
    app.elements.get('restore').listeners.click();
    await new Promise(resolve => setImmediate(resolve));
    app.elements.get('forget').listeners.click();
    await new Promise(resolve => setImmediate(resolve));

    assert.ok(app.postedMessages.length >= 6);
    assert.equal(app.postedMessages[0].message.type, 'saved-import-request');
    assert.equal(app.postedMessages[0].message.action, 'load');
    assert.equal(app.postedMessages[0].targetOrigin, '*');

    const postBootstrap = app.postedMessages.slice(1);
    const seenTypes = new Set(postBootstrap.map(entry => `${entry.message.type}:${entry.message.action || ''}`));
    assert.ok(seenTypes.has('recovery-status-request:'), `${allowedOrigin}: expected recovery-status-request`);
    assert.ok(seenTypes.has('design-context-request:'), `${allowedOrigin}: expected design-context-request`);
    assert.ok(seenTypes.has('saved-import-request:save'), `${allowedOrigin}: expected saved-import-request save`);
    assert.ok(seenTypes.has('apply-language:'), `${allowedOrigin}: expected apply-language`);
    assert.ok(seenTypes.has('switch-direction:'), `${allowedOrigin}: expected switch-direction`);
    assert.ok(seenTypes.has('restore-localization:'), `${allowedOrigin}: expected restore-localization`);
    assert.ok(seenTypes.has('saved-import-request:forget'), `${allowedOrigin}: expected saved-import-request forget`);
    for (const entry of postBootstrap) {
      assert.equal(entry.targetOrigin, allowedOrigin,
        `${entry.message.type} (${entry.message.action || ''}) must target pinned ${allowedOrigin}`);
    }
  }
});

test('opaque, invalid, and non-canonical event.origin replies are rejected before pinning parentOrigin', async () => {
  const replies = [];
  const app = await ui(undefined, { holdReplies: replies });
  assert.equal(replies.length, 1);
  assert.equal(app.postedMessages.length, 1);
  assert.equal(app.postedMessages[0].targetOrigin, '*');

  const invalidOrigins = [
    'null',
    '',
    undefined,
    null,
    '*',
    'http://evil.example',
    'http://design.penpot.app',
    'http://localhost.evil.example',
    'http://127.0.0.1.evil.example',
    'http://0.0.0.0:3449',
    'file://',
    'file:///Users/test/index.html',
    'javascript:alert(1)',
    'data:text/html,hi',
    'https://design.penpot.app/',
    'https://design.penpot.app/path',
    'https://user:pass@design.penpot.app',
    'https://design.penpot.app:443',
    'https://DESIGN.PENPOT.APP',
    ' https://design.penpot.app '
  ];
  for (const origin of invalidOrigins) {
    app.events.message({ source: app.parent, origin, data: replies[0] });
  }
  // Unsolicited or mismatched-requestId replies from a valid origin must not pin parentOrigin either.
  app.events.message({
    source: app.parent,
    origin: 'https://other.example',
    data: { type: 'design-context-changed', reason: 'navigation' }
  });
  app.events.message({
    source: app.parent,
    origin: 'https://other.example',
    data: { ...replies[0], requestId: 999 }
  });
  app.events.message({
    source: app.parent,
    origin: 'https://other.example',
    data: { ...replies[0], action: 'save' }
  });

  assert.equal(app.elements.get('translation-file').disabled, true);
  assert.equal(app.postedMessages.length, 1, 'no follow-up requests should be sent before valid origin pins');

  // Once the real Penpot origin replies, it pins and controls unlock.
  app.events.message({ source: app.parent, origin: 'https://design.penpot.app', data: replies[0] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('translation-file').disabled, false);
  assert.equal(app.postedMessages[1].message.type, 'recovery-status-request');
  assert.equal(app.postedMessages[1].targetOrigin, 'https://design.penpot.app');
});

test('messages with mismatched or opaque event.origin are ignored after parentOrigin is pinned', async () => {
  const applyReplies = [];
  const contextReplies = [];
  const restoreReplies = [];
  const storageReplies = [];
  const layer = { id: 'layer-1', name: 'i18n.title', characters: 'Original', direction: 'ltr', align: 'left' };
  const app = await ui(undefined, {
    currentPage: { id: 'page-1', findShapes: () => [layer] },
    holdContextReplies: contextReplies,
    holdApplyReplies: applyReplies,
    holdRestoreReplies: restoreReplies,
    holdReplies: storageReplies
  });

  // Pin to https://design.penpot.app via initial load reply.
  app.events.message({ source: app.parent, origin: 'https://design.penpot.app', data: storageReplies.shift() });
  await new Promise(resolve => setImmediate(resolve));

  // Foreign/mismatched design-context-changed is ignored.
  const recoveryBefore = app.recoveryRequests.length;
  for (const badOrigin of ['https://evil.example', 'null', '', undefined, 'http://localhost:3449']) {
    app.events.message({
      source: app.parent,
      origin: badOrigin,
      data: { type: 'design-context-changed', reason: 'navigation' }
    });
  }
  assert.equal(app.recoveryRequests.length, recoveryBefore);

  // Import: design-context-result from wrong origin is ignored; matching origin completes import.
  const pendingImport = importFile(app, '{"EN":{"title":"Hello"}}');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contextReplies.length, 1);
  app.events.message({ source: app.parent, origin: 'https://evil.example', data: contextReplies[0] });
  app.events.message({ source: app.parent, origin: 'null', data: contextReplies[0] });
  assert.equal(app.storageRequests.length, 1, 'save must not run before pinned origin answers context request');
  app.events.message({ source: app.parent, origin: 'https://design.penpot.app', data: contextReplies.shift() });
  await pendingImport;

  // Save reply from wrong origin is ignored; matching origin completes save.
  assert.equal(storageReplies.length, 1);
  app.events.message({ source: app.parent, origin: 'https://evil.example', data: { ...storageReplies[0], ok: false } });
  assert.match(app.elements.get('remember-status').textContent, /Saving/);
  app.events.message({ source: app.parent, origin: 'https://design.penpot.app', data: storageReplies.shift() });
  assert.match(app.elements.get('remember-status').textContent, /Saved for this design/);

  // Apply reply from wrong origin is ignored; matching origin completes apply.
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  storageReplies.shift(); // save reply for language selection
  assert.equal(applyReplies.length, 1);
  app.events.message({ source: app.parent, origin: 'https://evil.example', data: applyReplies[0] });
  app.events.message({ source: app.parent, origin: 'null', data: applyReplies[0] });
  assert.equal(app.elements.get('language').disabled, true);
  app.events.message({ source: app.parent, origin: 'https://design.penpot.app', data: applyReplies.shift() });
  assert.equal(app.elements.get('language').disabled, false);

  // Restore reply from wrong origin is ignored; matching origin completes restore.
  app.elements.get('restore').listeners.click();
  assert.equal(restoreReplies.length, 1);
  app.events.message({ source: app.parent, origin: 'https://evil.example', data: restoreReplies[0] });
  assert.equal(app.elements.get('restore').disabled, true);
  app.events.message({ source: app.parent, origin: 'https://design.penpot.app', data: restoreReplies.shift() });
  assert.equal(app.elements.get('scope').disabled, false);

  // Every post-bootstrap postMessage targeted the pinned origin only.
  for (const entry of app.postedMessages.slice(1)) {
    assert.equal(entry.targetOrigin, 'https://design.penpot.app');
  }
});

test('failed storage load with valid fileId still pins parentOrigin; missing fileId pins nothing', async () => {
  const brokenStorage = {
    getItem() { throw new Error('Storage denied'); },
    setItem() { throw new Error('Storage denied'); },
    removeItem() { throw new Error('Storage denied'); }
  };
  const app = await ui(undefined, { localStorage: brokenStorage });
  await importFile(app, '{"EN":{"title":"Hello"}}');
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.postedMessages[0].targetOrigin, '*');
  for (const entry of app.postedMessages.slice(1)) {
    assert.equal(entry.targetOrigin, 'https://design.penpot.app');
  }

  // Without a valid fileId on startup load, parentOrigin is not pinned and no later messages are sent.
  const replies = [];
  const noFile = await ui(undefined, { holdReplies: replies });
  noFile.events.message({
    source: noFile.parent,
    origin: 'https://design.penpot.app',
    data: { type: 'saved-import-result', requestId: replies[0].requestId, action: 'load',
      protocolVersion: 1, ok: false, fileId: null }
  });
  await importFile(noFile, '{"EN":{"title":"Hello"}}');
  assert.equal(noFile.postedMessages.length, 1);
});

test('HTML defines a strict document CSP without unsafe-inline, no inline styles, and no-referrer without meta frame-ancestors', () => {
  const csp = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)">/)?.[1];
  assert.ok(csp, 'Expected document Content-Security-Policy meta tag');
  assert.match(csp, /\bdefault-src 'none'/);
  assert.match(csp, /\bscript-src 'self'/);
  assert.match(csp, /\bstyle-src 'self'/);
  assert.match(csp, /\bconnect-src 'none'/);
  assert.match(csp, /\bobject-src 'none'/);
  assert.match(csp, /\bbase-uri 'none'/);
  assert.match(csp, /\bform-action 'none'/);
  assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'/);
  assert.doesNotMatch(csp, /\bframe-ancestors\b/,
    'frame-ancestors is ignored in <meta> and must be configured as an HTTP header');
  assert.doesNotMatch(html, /<style\b/i, 'Inline <style> blocks should be extracted to ui.css');
  assert.doesNotMatch(html, /\sstyle=/i, 'Inline style attributes violate strict style-src');
  assert.match(html, /<meta\s+name="referrer"\s+content="no-referrer">/);
});

test('UI imports store compact v2 records, enforce cross-file LRU eviction, and reload cleanly', async () => {
  const storage = new Map();
  const makeBigDict = (label, bytes) => {
    const chunk = 'z'.repeat(10000);
    const map = {};
    for (let i = 0; i < Math.floor(bytes / 10020); i++) map[`${label}.${i}`] = chunk;
    return { EN: map };
  };
  const appA = await ui(undefined, { storage, fileId: 'file-a' });
  const prettyA = JSON.stringify(makeBigDict('a', 600 * 1024), null, 2);
  await importFile(appA, prettyA, { name: 'a.json' });
  const storedA = storage.get('localization.saved-import.v1:file-a');
  assert.ok(Buffer.byteLength(storedA) < Buffer.byteLength(prettyA),
    'compact v2 storage should be smaller than pretty-printed source JSON');
  assert.equal(JSON.parse(storedA).version, 2);

  const appB = await ui(undefined, { storage, fileId: 'file-b' });
  await importFile(appB, JSON.stringify(makeBigDict('b', 600 * 1024)), { name: 'b.json' });

  // Reopen file-a so it is most recently used, then import into file-c to trigger LRU eviction of file-b.
  const reopenedA = await ui(undefined, { storage, fileId: 'file-a' });
  assert.equal(reopenedA.elements.get('source').textContent, 'Source: a.json (saved copy)');

  const appC = await ui(undefined, { storage, fileId: 'file-c' });
  await importFile(appC, JSON.stringify(makeBigDict('c', 600 * 1024)), { name: 'c.json' });
  assert.equal(storage.has('localization.saved-import.v1:file-a'), true);
  assert.equal(storage.has('localization.saved-import.v1:file-b'), false);
  assert.equal(storage.has('localization.saved-import.v1:file-c'), true);
});

test('Forget all saved files clears every design file copy, preserves unrelated keys, and handles failures safely', async () => {
  const storage = new Map([['unrelated.key', 'keep']]);
  const appA = await ui(dictionary, { storage, fileId: 'file-a' });
  await ui({ JA: { title: 'こんにちは' } }, { storage, fileId: 'file-b' });
  assert.equal(storage.size, 3);

  appA.elements.get('forget-all').listeners.click();
  assert.equal(appA.elements.get('forget-all').disabled, true);
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(Array.from(storage.entries()), [['unrelated.key', 'keep']]);
  assert.equal(appA.elements.get('language').disabled, true);
  assert.equal(appA.elements.get('source').textContent, 'Source: no file selected');
  assert.equal(appA.elements.get('choose-file').textContent, 'Choose JSON file…');
  assert.match(appA.elements.get('remember-status').textContent, /No saved files in this browser/);
  assert.match(appA.elements.get('status').textContent, /All saved files in this browser forgotten/);
  assert.equal(appA.postedMessages.at(-1).message.action, 'forget-all');
  assert.equal(appA.postedMessages.at(-1).targetOrigin, 'https://design.penpot.app');

  // Reopening both files sees no saved dictionary.
  const reopenedA = await ui(undefined, { storage, fileId: 'file-a' });
  const reopenedB = await ui(undefined, { storage, fileId: 'file-b' });
  assert.equal(reopenedA.elements.get('language').disabled, true);
  assert.equal(reopenedB.elements.get('language').disabled, true);

  // Failed forget-all retains the active import, releases controls, and allows retrying.
  const options = { storage, fileId: 'file-a' };
  const retryApp = await ui(dictionary, options);
  retryApp.elements.get('language').value = 'EN';
  retryApp.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  options.failStorageSend = 'forget-all';
  assert.doesNotThrow(() => retryApp.elements.get('forget-all').listeners.click());
  for (const id of ['translation-file', 'choose-file', 'language', 'scope', 'apply', 'forget', 'forget-all']) {
    assert.equal(retryApp.elements.get(id).disabled, false);
  }
  assert.equal(retryApp.elements.get('language').value, 'EN');
  assert.match(retryApp.elements.get('remember-status').textContent, /Saved copies were not cleared/);
  assert.doesNotMatch(retryApp.elements.get('remember-status').textContent, /SANITIZED/);
  options.failStorageSend = null;
  retryApp.elements.get('forget-all').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(Array.from(storage.entries()), [['unrelated.key', 'keep']]);
  assert.equal(retryApp.elements.get('language').disabled, true);
});

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timers.set(id, { id, fn, delay, runAt: now + Math.max(0, Number(delay) || 0) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let next = null;
        for (const timer of timers.values()) {
          if (timer.runAt <= target && (!next || timer.runAt < next.runAt || (timer.runAt === next.runAt && timer.id < next.id))) {
            next = timer;
          }
        }
        if (!next) break;
        timers.delete(next.id);
        now = next.runAt;
        next.fn();
      }
      now = target;
    },
    pendingCount() {
      return timers.size;
    }
  };
}

test('UI and adapter PROTOCOL_VERSION stay aligned and mismatched handshake blocks mutations cleanly', async () => {
  const uiSource = readFileSync(path.join(pluginDirectory, scriptSource), 'utf8');
  const adapterSource = readFileSync(path.join(__dirname, '..', 'src', 'plugin.js'), 'utf8');
  const uiVersion = uiSource.match(/const PROTOCOL_VERSION = (\d+);/)?.[1];
  const adapterVersion = adapterSource.match(/const PROTOCOL_VERSION = (\d+);/)?.[1];
  assert.ok(uiVersion, 'PROTOCOL_VERSION must be declared in plugin/ui.js');
  assert.equal(uiVersion, adapterVersion, 'UI and adapter PROTOCOL_VERSION must match');

  for (const badReply of [
    // Simulates an older cached plugin.js replying without protocolVersion.
    { type: 'saved-import-result', action: 'load', ok: true, fileId: 'file-a', record: null },
    // Simulates a newer plugin.js replying with an incompatible protocolVersion.
    { type: 'saved-import-result', action: 'load', ok: false, protocolVersion: 99, error: 'Mismatch' }
  ]) {
    const replies = [];
    const clock = createFakeClock();
    const app = await ui(undefined, {
      holdReplies: replies,
      uiSetTimeout: clock.setTimeout,
      uiClearTimeout: clock.clearTimeout
    });
    assert.equal(app.storageRequests[0].protocolVersion, Number(uiVersion));
    assert.equal(clock.pendingCount(), 1);

    app.events.message({
      source: app.parent,
      origin: app.parentOrigin,
      data: { ...badReply, requestId: replies[0].requestId }
    });
    assert.equal(clock.pendingCount(), 0, 'handshake reply should cancel startup timeout');
    assert.match(app.elements.get('status').textContent, /versions do not match/i);
    assert.equal(app.elements.get('status').classList.contains('error'), true);
    assert.match(app.elements.get('remember-status').textContent, /versions do not match/i);
    assert.equal(app.elements.get('direction-status').textContent, 'Direction is unavailable.');
    for (const id of ['translation-file', 'choose-file', 'language', 'scope', 'apply',
      'restore', 'forget', 'forget-all', 'switch-direction', 'target-direction']) {
      assert.equal(app.elements.get(id).disabled, true, `${id} must stay disabled on version mismatch`);
    }
    assert.equal(app.postedMessages.length, 1, 'no recovery or mutation messages may be sent after mismatch');

    // Attempting to import or send messages afterward does nothing.
    await importFile(app, '{"EN":{"title":"Hello"}}');
    assert.equal(app.postedMessages.length, 1);
    assert.equal(app.messages.length, 0);
  }
});

test('UI request timeouts release busy state for startup, storage, context, apply, direction, restore, and recovery, and ignore late replies', async () => {
  // 1. Startup load timeout releases busy state, surfaces error, and ignores late replies.
  {
    const clock = createFakeClock();
    const replies = [];
    const app = await ui(undefined, {
      holdReplies: replies,
      uiSetTimeout: clock.setTimeout,
      uiClearTimeout: clock.clearTimeout
    });
    assert.equal(app.elements.get('translation-file').disabled, true);
    assert.match(app.elements.get('remember-status').textContent, /Loading saved file/);

    clock.advance(9999);
    assert.equal(app.elements.get('translation-file').disabled, true);
    clock.advance(1);
    assert.equal(app.elements.get('translation-file').disabled, false);
    assert.equal(app.elements.get('apply').disabled, true);
    assert.match(app.elements.get('remember-status').textContent, /Timed out waiting for Penpot/i);
    assert.match(app.elements.get('status').textContent, /startup timed out/i);
    assert.equal(app.elements.get('status').classList.contains('error'), true);
    assert.equal(app.elements.get('direction-status').textContent, 'Direction is unavailable.');

    // Late startup reply is ignored.
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: replies[0] });
    assert.equal(app.recoveryRequests.length, 0);
    assert.equal(app.elements.get('forget').disabled, true);
  }

  // 2. Context capture timeout aborts import cleanly, preserves prior dictionary, and ignores late context reply.
  {
    const clock = createFakeClock();
    const contextReplies = [];
    const app = await ui(undefined, {
      holdContextReplies: contextReplies,
      uiSetTimeout: clock.setTimeout,
      uiClearTimeout: clock.clearTimeout
    });
    assert.equal(clock.pendingCount(), 0, 'normal startup and recovery clear all timers');

    const pendingImport = importFile(app, '{"EN":{"title":"Hello"}}');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(contextReplies.length, 1);
    assert.equal(app.elements.get('choose-file').disabled, true);
    clock.advance(10000);
    await pendingImport;

    assert.equal(app.elements.get('choose-file').disabled, false);
    assert.equal(app.elements.get('translation-file').value, '');
    assert.match(app.elements.get('status').textContent, /Cannot import translations:.*Timed out checking the current design page/i);
    assert.equal(app.elements.get('status').classList.contains('error'), true);
    // Late context reply has no effect.
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: contextReplies[0] });
    assert.equal(app.elements.get('language').disabled, true);
  }

  // 3. Apply, direction switch, restore, storage (save/forget), and recovery timeouts all recover cleanly.
  {
    const clock = createFakeClock();
    const applyReplies = [];
    const directionReplies = [];
    const restoreReplies = [];
    const recoveryReplies = [];
    const storageReplies = [];
    const layer = { id: 'layer-1', name: 'i18n.title', characters: 'Original', direction: 'ltr', align: 'left' };
    const options = {
      currentPage: { id: 'page-1', findShapes: () => [layer] },
      uiSetTimeout: clock.setTimeout,
      uiClearTimeout: clock.clearTimeout
    };
    const app = await ui({ EN: { title: 'Hello' }, ES: { title: 'Hola' } }, options);
    assert.equal(clock.pendingCount(), 0, 'completed import clears all timers');

    // First apply once normally so Apply button is enabled and Restore is available.
    app.elements.get('language').value = 'EN';
    app.elements.get('language').listeners.change();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(clock.pendingCount(), 0);
    assert.equal(app.elements.get('apply').disabled, false);
    assert.equal(app.elements.get('restore').disabled, false);

    // Background recovery timeout preserves existing directionContext and unblocks later probes.
    options.holdRecoveryReplies = recoveryReplies;
    app.events.message({
      source: app.parent,
      origin: app.parentOrigin,
      data: { type: 'design-context-changed', reason: 'contentsave' }
    });
    assert.equal(recoveryReplies.length, 1);
    assert.equal(app.elements.get('direction-status').textContent, 'Direction: LTR');
    clock.advance(15000);
    assert.equal(app.elements.get('direction-status').textContent, 'Direction: LTR');
    assert.equal(clock.pendingCount(), 0);
    recoveryReplies.length = 0;

    // Apply timeout -> releases busy state, marks Try again, restores focus, ignores late reply.
    options.holdApplyReplies = applyReplies;
    app.elements.get('apply').focus();
    app.elements.get('apply').listeners.click();
    assert.equal(app.elements.get('apply').textContent, 'Applying…');
    assert.equal(app.elements.get('language').disabled, true);
    clock.advance(29999);
    assert.equal(app.elements.get('language').disabled, true);
    clock.advance(1);
    assert.equal(app.elements.get('language').disabled, false);
    assert.equal(app.elements.get('apply').disabled, false);
    assert.equal(app.elements.get('apply').textContent, 'Try again');
    assert.equal(app.document.activeElement, app.elements.get('apply'));
    assert.match(app.elements.get('status').textContent, /Timed out waiting for Penpot to apply translations/i);
    assert.equal(app.elements.get('status').classList.contains('error'), true);

    // Late apply reply is ignored.
    const timedOutApplyStatus = app.elements.get('status').textContent;
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: applyReplies.shift() });
    assert.equal(app.elements.get('status').textContent, timedOutApplyStatus);

    // The recovery probe triggered on apply timeout also times out after 15s instead of hanging on "Checking direction…".
    assert.equal(app.elements.get('direction-status').textContent, 'Checking direction…');
    assert.equal(recoveryReplies.length, 1);
    clock.advance(15000);
    assert.equal(app.elements.get('direction-status').textContent, 'Direction is unavailable.');
    assert.equal(clock.pendingCount(), 0);

    // Deliver a fresh recovery reply via scope change so direction controls and Restore are enabled.
    options.holdRecoveryReplies = null;
    app.elements.get('scope').value = 'file';
    app.elements.get('scope').listeners.change();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.elements.get('switch-direction').disabled, false);
    assert.equal(app.elements.get('restore').disabled, false);

    // Direction switch timeout -> releases busy state, surfaces error, ignores late reply.
    options.holdDirectionReplies = directionReplies;
    app.elements.get('switch-direction').listeners.click();
    assert.equal(app.elements.get('scope').disabled, true);
    clock.advance(30000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(app.elements.get('scope').disabled, false);
    assert.match(app.elements.get('status').textContent, /Timed out waiting for Penpot to switch direction/i);
    const timedOutDirStatus = app.elements.get('status').textContent;
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: directionReplies.shift() });
    assert.equal(app.elements.get('status').textContent, timedOutDirStatus);

    // Restore timeout -> releases busy state, restores button text and focus, ignores late reply.
    options.holdRestoreReplies = restoreReplies;
    app.elements.get('restore').focus();
    app.elements.get('restore').listeners.click();
    assert.equal(app.elements.get('restore').textContent, 'Restoring…');
    assert.equal(app.elements.get('scope').disabled, true);
    clock.advance(30000);
    assert.equal(app.elements.get('scope').disabled, false);
    assert.equal(app.elements.get('restore').textContent, 'Restore all pages');
    assert.equal(app.document.activeElement, app.elements.get('restore'));
    assert.match(app.elements.get('status').textContent, /Timed out waiting for Penpot to restore/i);
    await new Promise(resolve => setImmediate(resolve));
    const timedOutRestoreStatus = app.elements.get('status').textContent;
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: restoreReplies.shift() });
    assert.equal(app.elements.get('status').textContent, timedOutRestoreStatus);

    // Forget and forget-all timeouts -> release loading lock and keep active dictionary intact for retry.
    options.holdReplies = storageReplies;
    app.elements.get('forget').listeners.click();
    assert.equal(app.elements.get('forget').disabled, true);
    assert.equal(app.elements.get('scope').disabled, true);
    clock.advance(10000);
    assert.equal(app.elements.get('forget').disabled, false);
    assert.equal(app.elements.get('scope').disabled, false);
    assert.equal(app.elements.get('language').value, 'EN');
    assert.match(app.elements.get('remember-status').textContent, /Timed out clearing saved file/i);
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: storageReplies.shift() });
    assert.equal(app.elements.get('language').value, 'EN');

    app.elements.get('forget-all').listeners.click();
    assert.equal(app.elements.get('forget-all').disabled, true);
    clock.advance(10000);
    assert.equal(app.elements.get('forget-all').disabled, false);
    assert.match(app.elements.get('remember-status').textContent, /Timed out clearing saved files/i);
    app.events.message({ source: app.parent, origin: app.parentOrigin, data: storageReplies.shift() });
    assert.equal(app.elements.get('language').value, 'EN');

    // Save timeout -> reports error without blocking active translations.
    options.holdApplyReplies = null;
    app.elements.get('language').value = 'ES';
    app.elements.get('language').listeners.change();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(app.elements.get('remember-status').textContent, /Saving/);
    clock.advance(10000);
    assert.match(app.elements.get('remember-status').textContent, /Timed out saving for this design file/i);
    assert.equal(app.elements.get('language').disabled, false);
    assert.equal(clock.pendingCount(), 0);
  }
});

test('UI caps and truncates missing translation keys in #status and validates missingTotal', async () => {
  // 1. End-to-end UI + adapter with 25 missing keys including oversized ASCII and emoji surrogate keys.
  const longAscii = `a_${'x'.repeat(80)}`;
  const longEmoji = `b_${'😀'.repeat(45)}`;
  const shortKeys = Array.from({ length: 23 }, (_, index) => `k${String(index + 1).padStart(2, '0')}`);
  const layers = [longAscii, longEmoji, ...shortKeys].map((key, index) => ({
    id: `missing-${index}`, name: `i18n.${key}`, characters: 'Original', direction: 'ltr', align: 'left'
  }));
  const currentPage = { id: 'page-missing', findShapes: criteria => (criteria?.type === 'board' ? [] : layers) };
  const app = await ui({ EN: {} }, { currentPage });

  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));

  const status = app.elements.get('status');
  assert.equal(status.classList.contains('warning'), true);
  assert.equal(status.classList.contains('error'), false);
  const missingLine = status.textContent.split('\n').find(line => line.startsWith('Missing translation keys:'));
  assert.ok(missingLine, 'expected Missing translation keys summary line');
  assert.ok(missingLine.includes(`${longAscii.slice(0, 40)}…`));
  assert.ok(missingLine.includes(`b_${'😀'.repeat(38)}…`));
  assert.ok(!missingLine.includes('x'.repeat(45)), 'oversized ASCII tail must be truncated');
  assert.ok(missingLine.endsWith(', and 5 more'), `expected ", and 5 more" suffix, got: ${missingLine}`);
  assert.ok(!missingLine.includes('k19'), 'keys beyond the 20-key cap must be omitted');

  // 2. UI independently caps and truncates oversized synthetic payloads even without missingTotal.
  const replies = [];
  const syntheticApp = await ui({ EN: {} }, { holdApplyReplies: replies });
  syntheticApp.elements.get('language').value = 'EN';
  syntheticApp.elements.get('language').listeners.change();
  const oversizedKeys = Array.from({ length: 24 }, (_, index) => `key_${String(index + 1).padStart(2, '0')}_${'z'.repeat(60)}`);
  const syntheticReply = { ...replies[0], missing: oversizedKeys };
  delete syntheticReply.missingTotal;
  syntheticApp.events.message({ source: syntheticApp.parent, origin: syntheticApp.parentOrigin, data: syntheticReply });
  const syntheticLine = syntheticApp.elements.get('status').textContent
    .split('\n')
    .find(line => line.startsWith('Missing translation keys:'));
  assert.ok(syntheticLine);
  assert.ok(syntheticLine.includes(`${oversizedKeys[0].slice(0, 40)}…`));
  assert.ok(!syntheticLine.includes('z'.repeat(45)));
  assert.ok(syntheticLine.endsWith(', and 4 more'));
  assert.ok(!syntheticLine.includes('key_21'));

  // 3. Malformed missingTotal values are rejected and release busy controls.
  for (const malformed of [
    { missing: ['a'], missingTotal: 0 },
    { missing: [], missingTotal: 3 },
    { missing: ['a'], missingTotal: -1 },
    { missing: ['a'], missingTotal: '1' },
    { missing: ['a'], missingTotal: null }
  ]) {
    const held = [];
    const checkApp = await ui({ EN: {} }, { holdApplyReplies: held });
    checkApp.elements.get('language').value = 'EN';
    checkApp.elements.get('language').listeners.change();
    checkApp.events.message({
      source: checkApp.parent,
      origin: checkApp.parentOrigin,
      data: { ...held[0], ...malformed }
    });
    assert.match(checkApp.elements.get('status').textContent, /Invalid localization result/);
    assert.equal(checkApp.elements.get('status').classList.contains('error'), true);
    assert.equal(checkApp.elements.get('language').disabled, false);
    assert.equal(checkApp.elements.get('apply').disabled, false);
  }
});

test('UI warns on empty translation values set to a single space, caps keys, and rejects malformed emptyValues payloads', async () => {
  // 1. End-to-end UI + adapter with 25 empty keys including oversized ASCII, emoji, and HTML-like token.
  const longAscii = `a_${'x'.repeat(80)}`;
  const longEmoji = `b_${'😀'.repeat(45)}`;
  const htmlKey = 'c_<img src=x onerror=alert(1)>';
  const shortKeys = Array.from({ length: 22 }, (_, index) => `k${String(index + 1).padStart(2, '0')}`);
  const allKeys = [longAscii, longEmoji, htmlKey, ...shortKeys];
  const layers = allKeys.map((key, index) => ({
    id: `empty-${index}`, name: `i18n.${key}`, characters: 'Original', direction: 'ltr', align: 'left'
  }));
  const currentPage = { id: 'page-empty', findShapes: criteria => (criteria?.type === 'board' ? [] : layers) };
  const strings = Object.fromEntries(allKeys.map(key => [key, '']));
  const app = await ui({ FR: strings }, { currentPage });

  app.elements.get('language').value = 'FR';
  app.elements.get('language').listeners.change();
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(layers.every(layer => layer.characters === ' '));
  const status = app.elements.get('status');
  assert.equal(status.classList.contains('warning'), true);
  assert.equal(status.classList.contains('error'), false);
  assert.equal(app.elements.get('apply').textContent, 'Apply to current page');
  const emptyLine = status.textContent
    .split('\n')
    .find(line => line.startsWith('Empty translation value(s) for FR were set to a single space'));
  assert.ok(emptyLine, `expected empty translation warning line, got: ${status.textContent}`);
  assert.ok(emptyLine.includes(`${longAscii.slice(0, 40)}…`));
  assert.ok(emptyLine.includes(`b_${'😀'.repeat(38)}…`));
  assert.ok(emptyLine.includes(htmlKey));
  assert.ok(!emptyLine.includes('x'.repeat(45)), 'oversized ASCII tail must be truncated');
  assert.ok(emptyLine.endsWith(', and 5 more'), `expected ", and 5 more" suffix, got: ${emptyLine}`);
  assert.ok(!emptyLine.includes('k18'), 'keys beyond the 20-key cap must be omitted');

  // 2. Malformed emptyValues / emptyValuesTotal values are rejected and release busy controls.
  for (const malformed of [
    { emptyValues: ['a'], emptyValuesTotal: 0 },
    { emptyValues: [], emptyValuesTotal: 2 },
    { emptyValues: ['a'], emptyValuesTotal: -1 },
    { emptyValues: ['a'], emptyValuesTotal: '1' },
    { emptyValues: ['a'], emptyValuesTotal: null },
    { emptyValues: 'a', emptyValuesTotal: 1 },
    { emptyValues: [123], emptyValuesTotal: 1 }
  ]) {
    const held = [];
    const checkApp = await ui({ FR: { a: 'Bonjour' } }, { holdApplyReplies: held });
    checkApp.elements.get('language').value = 'FR';
    checkApp.elements.get('language').listeners.change();
    checkApp.events.message({
      source: checkApp.parent,
      origin: checkApp.parentOrigin,
      data: { ...held[0], ...malformed }
    });
    assert.match(checkApp.elements.get('status').textContent, /Invalid localization result/);
    assert.equal(checkApp.elements.get('status').classList.contains('error'), true);
    assert.equal(checkApp.elements.get('language').disabled, false);
    assert.equal(checkApp.elements.get('apply').disabled, false);
  }
});

test('UI handles recovery-status-request rejection during an in-flight adapter mutation cleanly', async () => {
  const clock = createFakeClock();
  let finishNavigation;
  const page1 = { id: 'p1', findShapes: () => [{ id: 't1', name: 'i18n.title', characters: 'A', direction: 'ltr', align: 'left' }] };
  const page2 = { id: 'p2', findShapes: () => [{ id: 't2', name: 'i18n.title', characters: 'B', direction: 'ltr', align: 'left' }] };
  const app = await ui({ EN: { title: 'Hello' } }, {
    currentPage: page1,
    pages: [page1, page2],
    uiSetTimeout: clock.setTimeout,
    uiClearTimeout: clock.clearTimeout
  });
  app.penpot.openPage = id => new Promise(resolve => {
    finishNavigation = () => {
      app.penpot.currentPage = app.penpot.currentFile.pages.find(candidate => candidate.id === id);
      resolve();
    };
  });

  app.elements.get('scope').value = 'file';
  app.elements.get('scope').listeners.change();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('direction-status').textContent, 'Direction: LTR');

  // Start file-scoped apply; adapter stalls in openPage, then UI times out at 30s and probes recovery status.
  app.elements.get('language').value = 'EN';
  app.elements.get('language').listeners.change();
  assert.equal(typeof finishNavigation, 'function');
  clock.advance(30000);
  await new Promise(resolve => setImmediate(resolve));

  // Adapter rejects the mid-mutation recovery-status-request so UI clears directionContext instead of showing stale/pending state.
  assert.equal(app.elements.get('direction-status').textContent, 'Direction is unavailable.');
  assert.equal(app.elements.get('switch-direction').hidden, true);
  assert.equal(app.elements.get('language').disabled, false);

  // Finish the stalled adapter navigation cleanly so no dangling promises remain.
  finishNavigation();
  await new Promise(resolve => setImmediate(resolve));
  finishNavigation();
  await new Promise(resolve => setImmediate(resolve));
});

test('UI stylesheet uses custom properties with prefers-color-scheme and explicit data-theme overrides without light-dark()', () => {
  const css = readFileSync(path.join(pluginDirectory, stylesheetHref), 'utf8');
  assert.doesNotMatch(css, /\blight-dark\s*\(/i, 'ui.css should not depend on CSS light-dark()');
  for (const token of [
    '--bg', '--text', '--text-muted', '--text-subtle',
    '--control-border', '--control-bg', '--accent', '--accent-text',
    '--status-bg', '--status-error', '--status-warning'
  ]) {
    assert.match(css, new RegExp(`${token}\\s*:`), `Expected custom property ${token} in ui.css`);
    assert.match(css, new RegExp(`var\\(${token}\\)`), `Expected var(${token}) usage in ui.css`);
  }
  assert.match(css, /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{[\s\S]*?:root:not\(\[data-theme="light"\]\)/);
  assert.match(css, /:root\[data-theme="light"\]\s*\{[^}]*color-scheme:\s*light;/);
  assert.match(css, /:root\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark;[^}]*--accent:\s*#9ab7ff;[^}]*--accent-text:\s*#111a2e;/);
  for (const directory of ['/', '/penpot-localization-plugin/plugin/']) {
    const themedUrl = new URL(`${directory}index.html?theme=dark`, 'https://example.test');
    assert.equal(new URL(stylesheetHref, themedUrl).href,
      `https://example.test${directory}ui.css`);
    assert.equal(new URL(scriptSource, themedUrl).href,
      `https://example.test${directory}ui.js`);
  }
});

test('UI syncs Penpot theme from ?theme=, startup load reply, and live themechange while validating origins and payloads', async () => {
  // 1. Initial ?theme= from penpot.ui.open applies synchronously before load reply arrives.
  const heldReplies = [];
  const darkApp = await ui(undefined, { theme: 'dark', holdReplies: heldReplies });
  assert.equal(darkApp.openedUrl, 'index.html?theme=dark');
  assert.equal(darkApp.document.documentElement.dataset.theme, 'dark');
  // Theme messages before parentOrigin is pinned are ignored.
  darkApp.events.message({
    source: darkApp.parent,
    origin: darkApp.parentOrigin,
    data: { type: 'theme-changed', theme: 'light' }
  });
  assert.equal(darkApp.document.documentElement.dataset.theme, 'dark');
  // Startup load reply can sync a theme change that occurred before bootstrap finished.
  darkApp.events.message({
    source: darkApp.parent,
    origin: darkApp.parentOrigin,
    data: { ...heldReplies[0], theme: 'light' }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(darkApp.document.documentElement.dataset.theme, 'light');

  // 2. Live penpot.on("themechange") updates data-theme end-to-end.
  darkApp.penpotEvents.themechange('dark');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(darkApp.document.documentElement.dataset.theme, 'dark');
  darkApp.penpotEvents.themechange('light');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(darkApp.document.documentElement.dataset.theme, 'light');

  // 3. Foreign source, mismatched/opaque origin, and invalid theme values are ignored.
  darkApp.events.message({
    source: {},
    origin: darkApp.parentOrigin,
    data: { type: 'theme-changed', theme: 'dark' }
  });
  darkApp.events.message({
    source: darkApp.parent,
    origin: 'https://evil.example',
    data: { type: 'theme-changed', theme: 'dark' }
  });
  darkApp.events.message({
    source: darkApp.parent,
    origin: 'null',
    data: { type: 'theme-changed', theme: 'dark' }
  });
  for (const invalidTheme of [undefined, null, '', 'system', 'DARK', '<script>', 42, {}]) {
    darkApp.events.message({
      source: darkApp.parent,
      origin: darkApp.parentOrigin,
      data: { type: 'theme-changed', theme: invalidTheme }
    });
  }
  assert.equal(darkApp.document.documentElement.dataset.theme, 'light');

  // 4. Missing or invalid ?theme= leaves data-theme unset for OS prefers-color-scheme fallback.
  for (const locationSearch of ['', '?theme=', '?theme=system', '?theme=DARK', '?foo=bar']) {
    const fallbackApp = await ui(undefined, { locationSearch });
    assert.equal(fallbackApp.document.documentElement.dataset.theme, undefined);
  }

  // 5. Load reply still applies valid theme when storage fails with a valid fileId,
  //    but rejects theme on protocol mismatch or untrusted origin.
  const storageFailApp = await ui(undefined, {
    theme: 'dark',
    locationSearch: '',
    localStorage: {
      getItem() { throw new Error('storage denied'); },
      setItem() {},
      removeItem() {},
      getKeys() { return []; }
    }
  });
  assert.equal(storageFailApp.document.documentElement.dataset.theme, 'dark');

  const mismatchHeld = [];
  const mismatchApp = await ui(undefined, { locationSearch: '', holdReplies: mismatchHeld });
  mismatchApp.events.message({
    source: mismatchApp.parent,
    origin: mismatchApp.parentOrigin,
    data: {
      type: 'saved-import-result',
      requestId: mismatchHeld[0].requestId,
      action: 'load',
      protocolVersion: 999,
      ok: false,
      theme: 'dark',
      error: 'Version mismatch'
    }
  });
  assert.equal(mismatchApp.document.documentElement.dataset.theme, undefined);
  mismatchApp.events.message({
    source: mismatchApp.parent,
    origin: mismatchApp.parentOrigin,
    data: { type: 'theme-changed', theme: 'dark' }
  });
  assert.equal(mismatchApp.document.documentElement.dataset.theme, undefined);
});
