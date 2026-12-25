const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..', 'plugin');
const code = readFileSync(path.join(root, 'plugin.js'), 'utf8');
let nextFixtureId = 0;
const fixtureId = prefix => `${prefix}-${++nextFixtureId}`;
const text = (name, characters = 'Original') => ({ id: fixtureId('shape'), name, characters });
function withPluginData(shape) {
  const data = new Map();
  shape.getPluginData = key => data.get(key) || '';
  shape.setPluginData = (key, value) => data.set(key, value);
  return shape;
}

function rtlText(name = 'i18n.login.title', characters = 'Original', align = 'left') {
  return withPluginData({ id: fixtureId('shape'), name, characters,
    direction: 'ltr', align });
}
const page = (...layers) => {
  for (const layer of layers) {
    if (!layer.id) layer.id = fixtureId('shape');
  }
  return { id: fixtureId('page'), findShapes(criteria) {
    if (criteria?.type === 'board') return [];
    if (criteria) assert.equal(criteria.type, 'text');
    return layers;
  }, getShapeById(id) { return layers.find(layer => layer.id === id) || null; } };
};

function preparePage(candidate) {
  if (!candidate.id) candidate.id = fixtureId('page');
  if (!candidate.getPluginData) withPluginData(candidate);
  if (!candidate.getShapeById) {
    let knownLayers = [];
    const findShapes = candidate.findShapes.bind(candidate);
    candidate.findShapes = criteria => {
      knownLayers = findShapes(criteria);
      if (Array.isArray(knownLayers)) {
        for (const layer of knownLayers) {
          if (!layer.id) layer.id = fixtureId('shape');
        }
      }
      return knownLayers;
    };
    candidate.getShapeById = id => knownLayers.find(layer => layer.id === id) || null;
  }
  return candidate;
}

function runtime(pages = [page()], overrides = {}) {
  pages = pages.map(preparePage);
  let receive;
  const messages = [];
  const opened = [];
  const errors = [];
  const history = [];
  const penpotEvents = {};
  const {
    setTimeout: customSetTimeout = setTimeout,
    clearTimeout: customClearTimeout = clearTimeout,
    TextEncoder: customTextEncoder = TextEncoder,
    setupPenpot,
    ...penpotOverrides
  } = overrides;
  const penpot = {
    currentPage: pages[0], currentFile: { id: 'file-a', pages },
    on(type, callback) { penpotEvents[type] = callback; },
    async openPage(id) { this.currentPage = this.currentFile.pages.find(page => page.id === id); },
    history: {
      undoBlockBegin() { const id = Symbol('history'); history.push(['begin', id]); return id; },
      undoBlockFinish(id) { history.push(['finish', id]); }
    },
    ui: { open: (...args) => opened.push(args), onMessage: fn => { receive = fn; },
      sendMessage: msg => messages.push(JSON.parse(JSON.stringify(msg))) },
    ...penpotOverrides
  };
  if (setupPenpot) setupPenpot(penpot);
  vm.runInNewContext(code, { penpot, TextEncoder: customTextEncoder, setTimeout: customSetTimeout,
    clearTimeout: customClearTimeout, console: { error: (...args) => errors.push(args) } });
  function request(message) {
    const index = messages.length;
    const pending = receive(message);
    if (messages.length > index || !pending) return messages[index];
    return pending.then(() => messages[index]);
  }
  return { opened, messages, errors, history, penpot, penpotEvents, send: receive, apply(extra = {}) {
    return request({ type: 'apply-language', requestId: 1, fileId: 'file-a', language: 'ES', scope: 'page',
      translations: { ES: { 'login.title': 'Hola' } }, ...extra });
  }, switchDirection(direction, extra = {}) {
    return request({ type: 'switch-direction', requestId: 1, fileId: 'file-a', scope: 'page',
      pageId: penpot.currentPage.id, direction, ...extra });
  }, restore(extra = {}) {
    return request({ type: 'restore-localization', requestId: 2, fileId: 'file-a', scope: 'page', ...extra });
  } };
}

test('manifest uses v2 and resolves shipped code and icon under a static subpath', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json')));
  assert.equal(manifest.version, 2);
  assert.equal(manifest.code, 'plugin.js');
  assert.equal(manifest.icon, 'icon.png');
  assert.match(manifest.description, /local JSON/i);
  assert.match(manifest.description, /LTR\/RTL/);
  assert.doesNotMatch(manifest.description, /Spanish|French|Chinese/);
  assert.deepEqual(manifest.permissions, ['content:read', 'content:write', 'allow:localstorage']);
  const manifestUrl = 'https://example.com/localization/v0.1.0/manifest.json?version=123';
  assert.equal(new URL(manifest.code, manifestUrl).pathname, '/localization/v0.1.0/plugin.js');
  assert.equal(new URL(manifest.icon, manifestUrl).pathname, '/localization/v0.1.0/icon.png');
  const icon = readFileSync(path.join(root, manifest.icon));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(icon.readUInt32BE(16), 400);
  assert.equal(icon.readUInt32BE(20), 400);
  assert.equal(runtime().opened[0][1], 'index.html');
});

test('current-page scope changes only tagged keys and updates repeated keys', () => {
  const a = text('i18n.login.title'), b = text('i18n.login.title');
  const plain = text('login.title'), emptyKey = text('i18n.');
  const other = text('i18n.login.title');
  const result = runtime([page(a, b, plain, emptyKey), page(other)]).apply();
  assert.equal(a.characters, 'Hola');
  assert.equal(b.characters, 'Hola');
  assert.equal(plain.characters, 'Original');
  assert.equal(emptyKey.characters, 'Original');
  assert.equal(other.characters, 'Original');
  assert.equal(result.changed, 2);
  assert.equal(result.tagged, 2);
  assert.equal(result.pageCount, 1);
});

test('file scope visits every page and repeated application is idempotent', async () => {
  const a = text('i18n.login.title'), b = text('i18n.login.title');
  const app = runtime([page(a), page(b)]);
  assert.equal((await app.apply({ scope: 'file' })).changed, 2);
  const second = await app.apply({ scope: 'file' });
  assert.equal(second.changed, 0);
  assert.equal(second.alreadyCorrect, 2);
  assert.equal(second.pageCount, 2);
});

test('missing and invalid values remain unchanged with sorted unique warnings', () => {
  const layers = ['z', 'a', 'z', 'toString'].map(k => text(`i18n.${k}`));
  const result = runtime([page(...layers)]).apply({ translations: { ES: {} } });
  assert.deepEqual(result.missing, ['a', 'toString', 'z']);
  assert.ok(layers.every(layer => layer.characters === 'Original'));
});

test('empty translations write a single space with a warning while Unicode updates literally', () => {
  const makePenpotText = (name, initial = 'Original') => {
    let value = initial;
    return {
      id: fixtureId('shape'),
      name,
      get characters() { return value; },
      set characters(next) {
        if (next === '') throw new Error('[PENPOT PLUGIN] Value not valid: . Code: :characters');
        value = next;
      }
    };
  };
  const a = makePenpotText('i18n.a'), b = makePenpotText('i18n.b');
  const mixed = {
    id: fixtureId('shape'),
    name: 'i18n.mixed_empty',
    characters: 'Styled',
    fontWeight: 'mixed'
  };
  const app = runtime([page(a, b, mixed)]);
  const first = app.apply({
    language: 'ZH',
    translations: { ZH: { a: '', b: '你好\n世界 <b>', mixed_empty: '' } }
  });
  assert.equal(a.characters, ' ');
  assert.equal(b.characters, '你好\n世界 <b>');
  assert.equal(mixed.characters, 'Styled');
  assert.equal(first.changed, 2);
  assert.equal(first.skipped, 1);
  assert.equal(first.failed, 0);
  assert.deepEqual(first.emptyValues, ['a']);
  assert.equal(first.emptyValuesTotal, 1);
  assert.equal(first.restoreAvailable, true);

  // Reapplying the same language is idempotent and still warns about the empty key.
  const second = app.apply({
    language: 'ZH',
    translations: { ZH: { a: '', b: '你好\n世界 <b>', mixed_empty: '' } }
  });
  assert.equal(second.changed, 0);
  assert.equal(second.alreadyCorrect, 2);
  assert.equal(second.failed, 0);
  assert.deepEqual(second.emptyValues, ['a']);
  assert.equal(second.emptyValuesTotal, 1);

  // Restore cleanly reverts the single-space fallback back to the original baseline.
  const restored = app.restore();
  assert.equal(restored.ok, true);
  assert.equal(restored.restored, 2);
  assert.equal(a.characters, 'Original');
  assert.equal(b.characters, 'Original');
});

test('empty translation key payload is capped to 20 sorted entries with 40-codepoint truncation and accurate emptyValuesTotal', () => {
  const longAscii = `a_${'x'.repeat(80)}`;
  const longEmoji = `b_${'😀'.repeat(45)}`;
  const exact40 = `c_${'y'.repeat(38)}`;
  const shortKeys = Array.from({ length: 22 }, (_, index) => `k${String(index + 1).padStart(2, '0')}`);
  const allKeys = [longAscii, longAscii, longEmoji, exact40, ...shortKeys];
  const layers = allKeys.map(key => text(`i18n.${key}`, 'Original'));
  const strings = Object.fromEntries(allKeys.map(key => [key, '']));
  const app = runtime([page(...layers)]);
  const result = app.apply({ language: 'FR', translations: { FR: strings } });

  assert.equal(result.ok, true);
  assert.equal(result.changed, allKeys.length);
  assert.equal(result.failed, 0);
  assert.equal(result.emptyValuesTotal, 25);
  assert.equal(result.emptyValues.length, 20);
  assert.equal(result.emptyValues[0], `${longAscii.slice(0, 40)}…`);
  assert.equal(result.emptyValues[1], `b_${'😀'.repeat(38)}…`);
  assert.equal(result.emptyValues[2], exact40);
  assert.deepEqual(result.emptyValues.slice(3), shortKeys.slice(0, 17));
  assert.ok(layers.every(layer => layer.characters === ' '));
});

test('mixed-style layers are skipped without writes while uniform layers update', () => {
  const properties = ['fontId', 'fontFamily', 'fontVariantId', 'fontSize', 'fontWeight',
    'fontStyle', 'lineHeight', 'letterSpacing', 'textTransform', 'textDecoration',
    'direction', 'align', 'fills'];
  let writes = 0;
  const mixed = properties.map(property => {
    const layer = { name: 'i18n.login.title', characters: 'Original' };
    Object.defineProperty(layer, property, { value: 'mixed' });
    Object.defineProperty(layer, 'characters', {
      get() { return 'Original'; },
      set() { writes++; }
    });
    return layer;
  });
  const uniform = text('i18n.login.title');
  const result = runtime([page(...mixed, uniform)]).apply();
  assert.equal(writes, 0);
  assert.ok(mixed.every(layer => layer.characters === 'Original'));
  assert.equal(uniform.characters, 'Hola');
  assert.equal(result.changed, 1);
  assert.equal(result.skipped, properties.length);
  assert.equal(result.failed, 0);
});

test('already-correct mixed text needs no style inspection or write', () => {
  let writes = 0;
  const layer = { name: 'i18n.login.title',
    get characters() { return 'Hola'; },
    set characters(value) { writes++; },
    get fontFamily() { throw new Error('must not inspect'); } };
  const result = runtime([page(layer)]).apply();
  assert.equal(writes, 0);
  assert.equal(result.alreadyCorrect, 1);
  assert.equal(result.skipped, 0);
  assert.equal(result.failed, 0);
});

test('style inspection failures perform no write and do not stop later layers', () => {
  let writes = 0;
  const unreadable = { name: 'i18n.login.title',
    get characters() { return 'Original'; },
    get fontFamily() { throw new Error('unavailable'); },
    set characters(value) { writes++; } };
  const uniform = text('i18n.login.title');
  const result = runtime([page(unreadable, uniform)]).apply();
  assert.equal(writes, 0);
  assert.equal(uniform.characters, 'Hola');
  assert.equal(result.changed, 1);
  assert.equal(result.skipped, 0);
  assert.equal(result.failed, 1);
});

test('invalid requests and absent file context never write', () => {
  const layer = text('i18n.login.title');
  const app = runtime([page(layer)]);
  for (const request of [{ language: 'DE' }, { scope: 'selection' },
    { translations: null }, { translations: { ES: [] } }, { translations: { ES: 'bad' } },
    { pageId: 42 }]) {
    assert.equal(app.apply(request).ok, false);
    assert.equal(layer.characters, 'Original');
  }
  for (const overrides of [{ currentPage: null }, { currentFile: null }]) {
    assert.equal(runtime([page(layer)], overrides).apply().ok, false);
  }
  app.send(null);
  app.send({ type: 'unrelated' });
  assert.equal(app.messages.length, 6);
});

test('setter failure is counted and remaining layers still update', () => {
  const broken = { name: 'i18n.login.title', get characters() { return 'Old'; },
    set characters(value) { throw new Error('read only'); } };
  const good = text('i18n.login.title');
  const result = runtime([page(broken, good)]).apply();
  assert.equal(result.failed, 1);
  assert.equal(result.changed, 1);
  assert.equal(good.characters, 'Hola');
});

test('apply plans every page before writing and groups successful writes in one history block', () => {
  let inspectedSecondPage = false;
  let characters = 'Original';
  const layer = { id: fixtureId('shape'), name: 'i18n.login.title',
    get characters() { return characters; },
    set characters(value) {
      assert.equal(inspectedSecondPage, true, 'all traversal finishes before the first write');
      characters = value;
    } };
  const first = page(layer);
  const second = preparePage({ findShapes() {
    inspectedSecondPage = true;
    throw new Error('Unavailable page');
  } });
  const app = runtime([first, second]);
  const result = app.apply({ scope: 'file' });
  assert.equal(result.changed, 1);
  assert.equal(result.failedPages, 1);
  assert.equal(characters, 'Hola');
  assert.equal(app.history.length, 2);
  assert.equal(app.history[0][0], 'begin');
  assert.equal(app.history[1][0], 'finish');
  assert.equal(app.history[1][1], app.history[0][1]);
});

test('history always closes after setter failures and reports finish failures without hiding writes', () => {
  const broken = { name: 'i18n.login.title', get characters() { return 'Original'; },
    set characters(value) { throw new Error('read only'); } };
  const good = text('i18n.login.title');
  const app = runtime([page(broken, good)]);
  const result = app.apply();
  assert.equal(result.changed, 1);
  assert.equal(result.failed, 1);
  assert.deepEqual(app.history.map(event => event[0]), ['begin', 'finish']);

  const finishFailure = runtime([page(text('i18n.login.title'))], { history: {
    undoBlockBegin() { return Symbol('history'); },
    undoBlockFinish() { throw new Error('history unavailable'); }
  } });
  const failedResult = finishFailure.apply();
  assert.equal(failedResult.changed, 1);
  assert.equal(failedResult.historyFailed, true);
});

test('restore closes history after setter failure and reports a finish failure with partial results', () => {
  let characters = 'Original';
  let failRestore = false;
  const layer = { name: 'i18n.login.title', get characters() { return characters; },
    set characters(value) {
      if (failRestore && value === 'Original') throw new Error('restore unavailable');
      characters = value;
    } };
  const app = runtime([page(layer)]);
  app.apply();
  failRestore = true;
  const failed = app.restore();
  assert.equal(failed.restored, 0);
  assert.equal(failed.failed, 1);
  assert.equal(failed.restoreAvailable, true);
  assert.deepEqual(app.history.map(event => event[0]),
    ['begin', 'finish', 'begin', 'finish']);

  let failFinish = false;
  const finishLayer = text('i18n.login.title');
  const finishApp = runtime([page(finishLayer)], { history: {
    undoBlockBegin() { return Symbol('history'); },
    undoBlockFinish() { if (failFinish) throw new Error('history unavailable'); }
  } });
  finishApp.apply();
  failFinish = true;
  const finishResult = finishApp.restore();
  assert.equal(finishResult.restored, 1);
  assert.equal(finishResult.historyFailed, true);
  assert.equal(finishLayer.characters, 'Original');
});

test('repeated language switches restore the first original text in one grouped operation', () => {
  const layer = text('i18n.login.title', 'Original');
  const app = runtime([page(layer)]);
  const spanish = app.apply();
  assert.equal(spanish.restoreAvailable, true);
  const french = app.apply({ requestId: 2, language: 'FR',
    translations: { FR: { 'login.title': 'Bonjour' } } });
  assert.equal(french.changed, 1);
  assert.equal(layer.characters, 'Bonjour');
  const restored = app.restore({ requestId: 3 });
  assert.equal(restored.restored, 1);
  assert.equal(restored.targeted, 1);
  assert.equal(restored.restoreAvailable, false);
  assert.equal(layer.characters, 'Original');
  assert.deepEqual(app.history.map(event => event[0]),
    ['begin', 'finish', 'begin', 'finish', 'begin', 'finish']);
});

test('restore never overwrites external edits and reports layers deleted outside the plugin', () => {
  const layers = [text('i18n.login.title', 'Original'), text('i18n.login.title', 'Other')];
  const currentPage = { id: fixtureId('page'),
    findShapes: () => layers,
    getShapeById: id => layers.find(layer => layer.id === id) || null };
  const app = runtime([currentPage]);
  assert.equal(app.apply().changed, 2);
  layers[0].characters = 'External edit';
  layers.splice(1, 1);
  const historyEvents = app.history.length;
  const result = app.restore();
  assert.equal(result.restored, 0);
  assert.equal(result.conflicts, 1);
  assert.equal(result.missingTargets, 1);
  assert.equal(result.restoreAvailable, true);
  assert.equal(layers[0].characters, 'External edit');
  assert.equal(app.history.length, historyEvents, 'a non-mutating restore adds no history block');
});

test('restore rejects another design file without touching either file', () => {
  const original = text('i18n.login.title', 'Original');
  const originalPage = page(original);
  const currentFile = { id: 'file-a', pages: [originalPage] };
  const app = runtime([originalPage], { currentFile });
  app.apply();
  const other = text('i18n.login.title', 'Other file');
  currentFile.id = 'file-b';
  currentFile.pages = [page(other)];
  const result = app.restore();
  assert.equal(result.ok, false);
  assert.equal(original.characters, 'Hola');
  assert.equal(other.characters, 'Other file');
});

test('an explicit apply after divergence rebases recovery to the external text', () => {
  const layer = text('i18n.login.title', 'Original');
  const app = runtime([page(layer)]);
  app.apply();
  layer.characters = 'External edit';
  app.apply({ requestId: 2, language: 'FR',
    translations: { FR: { 'login.title': 'Bonjour' } } });
  assert.equal(layer.characters, 'Bonjour');
  const result = app.restore({ requestId: 3 });
  assert.equal(result.restored, 1);
  assert.equal(layer.characters, 'External edit');
});

test('history start failures prevent writes and keep recovery unavailable', () => {
  const layer = text('i18n.login.title');
  const app = runtime([page(layer)], { history: {
    undoBlockBegin() { throw new Error('history unavailable'); },
    undoBlockFinish() { throw new Error('must not finish'); }
  } });
  const result = app.apply();
  assert.equal(result.changed, 0);
  assert.equal(result.failed, 1);
  assert.equal(result.historyFailed, true);
  assert.equal(result.restoreAvailable, false);
  assert.equal(layer.characters, 'Original');
});

test('unexpected setter readback is failed but remains recoverable', () => {
  let characters = 'Original';
  let normalize = true;
  const layer = { name: 'i18n.login.title', get characters() { return characters; },
    set characters(value) { characters = normalize ? 'Host-normalized text' : value; } };
  const app = runtime([page(layer)]);
  const applied = app.apply();
  assert.equal(applied.changed, 0);
  assert.equal(applied.failed, 1);
  assert.equal(applied.restoreAvailable, true);
  normalize = false;
  const restored = app.restore();
  assert.equal(restored.restored, 1);
  assert.equal(characters, 'Original');
  assert.equal(restored.restoreAvailable, false);
});

test('page traversal errors remain visible without concealing partial results', () => {
  const result = runtime([{ findShapes() { throw new Error('Unavailable page'); } }]).apply();
  assert.equal(result.ok, true);
  assert.equal(result.changed, 0);
  assert.equal(result.failedPages, 1);
});

test('direction and Restore report unfiltered page traversal failures', () => {
  const layer = rtlText();
  const brokenPage = { id: 'baseline-traversal-page',
    findShapes(criteria) {
      if (criteria && criteria.type === 'text') return [layer];
      throw new Error('Unavailable layout scan');
    },
    getShapeById(id) { return id === layer.id ? layer : null; } };
  const app = runtime([brokenPage]);

  const applied = app.apply({ language: 'EN',
    translations: { EN: { 'login.title': 'Hello' } } });
  assert.equal(applied.changed, 1);
  assert.equal(applied.failedPages, 0);
  assert.equal(layer.characters, 'Hello');
  assert.equal(app.switchDirection('rtl').failedPages, 1);
  assert.equal(layer.direction, 'ltr');

  const restored = app.restore();
  assert.equal(restored.restored, 1);
  assert.equal(restored.failedPages, 1);
  assert.equal(restored.restoreAvailable, true, 'the failed scan remains retryable');
  assert.equal(layer.characters, 'Original');
});

test('failure logs exclude imported keys, design text and raw host exceptions', () => {
  const key = 'SANITIZED_KEY';
  const replacement = 'SANITIZED_REPLACEMENT';
  const broken = { name: `i18n.${key}`, get characters() { return 'SANITIZED_ORIGINAL'; },
    set characters(value) { throw new Error(`SANITIZED_HOST_ERROR: ${value}`); } };
  const good = text(`i18n.${key}`);
  const setterApp = runtime([page(broken, good)]);
  const result = setterApp.apply({ translations: { ES: { [key]: replacement } } });
  assert.equal(result.failed, 1);
  assert.equal(result.changed, 1);
  assert.equal(good.characters, replacement);
  const traversalApp = runtime([{ findShapes() { throw new Error('SANITIZED_TRAVERSAL_ERROR'); } }]);
  assert.equal(traversalApp.apply().failedPages, 1);
  for (const app of [setterApp, traversalApp]) {
    const logged = app.errors.flat();
    assert.ok(logged.every(value => typeof value === 'string'), 'never log raw exceptions');
    assert.doesNotMatch(logged.join(' '), /SANITIZED_/);
  }
});

test('imported custom languages work and malformed selected maps fail before any writes', () => {
  const layer = text('i18n.login.title');
  const app = runtime([page(layer)]);
  assert.equal(app.apply({ language: 'de-DE', translations: { 'de-DE': { 'login.title': 'Hallo' } } }).changed, 1);
  for (const strings of [{ 'login.title': 'New', invalid: 5 },
    { 'login.title': 'x'.repeat(20001) }, { ' padded ': 'x' }]) {
    assert.equal(app.apply({ translations: { ES: strings } }).ok, false);
    assert.equal(layer.characters, 'Hallo');
  }
  const inherited = Object.create({ ES: { 'login.title': 'Inherited' } });
  assert.equal(app.apply({ translations: inherited }).ok, false);
  assert.equal(layer.characters, 'Hallo');

  assert.equal(app.apply({ translations: {
    ES: { 'login.title': 'Selected map is valid' },
    FR: { invalid: 42 }
  } }).ok, false, 'validate every map in the request envelope');
  const oversized = Object.fromEntries(Array.from({ length: 6000 }, (_, index) => [
    `key-${index}`, 'x'.repeat(200)
  ]));
  assert.equal(app.apply({ translations: { ES: oversized } }).ok, false);
  assert.equal(layer.characters, 'Hallo');
});

function savedImport(extra = {}) {
  return { version: 2, name: 'translations.json', language: 'EN', translations: { EN: { title: 'Hello' } }, ...extra };
}

function createMockStorage(initial = []) {
  const storage = new Map(initial);
  return {
    storage,
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
      getKeys: () => Array.from(storage.keys())
    }
  };
}

test('saved imports use distinct file keys and never write design text', () => {
  let writes = 0;
  const layer = { name: 'i18n.title', get characters() { return 'Original'; },
    set characters(value) { writes++; } };
  const { storage, localStorage } = createMockStorage();
  const appA = runtime([page(layer)], { localStorage });
  const appB = runtime([page(layer)], { localStorage, currentFile: { id: 'file-b', pages: [] } });
  const request = { type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a', record: savedImport() };
  appA.send(request);
  assert.equal(appA.messages.at(-1).ok, true);
  appB.send({ ...request, fileId: 'file-b', record: savedImport({ language: '' }) });
  assert.equal(storage.size, 2);
  const storedA = JSON.parse(storage.get('localization.saved-import.v1:file-a'));
  assert.equal(storedA.version, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(storedA, 'text'), false);
  assert.equal(Number.isSafeInteger(storedA.lastUsedAt) && storedA.lastUsedAt > 0, true);
  appA.send({ ...request, action: 'load', protocolVersion: 1 });
  assert.deepEqual(appA.messages.at(-1).record, savedImport());
  appB.send({ ...request, action: 'load', protocolVersion: 1 });
  assert.equal(appB.messages.at(-1).record.language, '');
  appA.send({ ...request, action: 'forget' });
  assert.equal(appA.messages.at(-1).ok, true);
  appA.send({ ...request, action: 'load', protocolVersion: 1 });
  assert.equal(appA.messages.at(-1).record, null);
  appB.send({ ...request, action: 'load', protocolVersion: 1 });
  assert.equal(appB.messages.at(-1).record.language, '');
  assert.equal(writes, 0);
});

test('storage requests validate records and context before accessing storage', () => {
  let storageWrites = 0;
  const app = runtime(undefined, { localStorage: {
    getKeys() { storageWrites++; return []; },
    setItem() { storageWrites++; }, removeItem() { storageWrites++; }
  } });
  const request = { type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a' };
  const invalid = [null, [], {}, savedImport({ version: 1 }), savedImport({ version: 3 }),
    { version: 1, name: 'translations.json', text: '{"EN":{"title":"Hello"}}', language: 'EN' },
    savedImport({ name: '' }),
    savedImport({ name: 'x'.repeat(1025) }), savedImport({ translations: [] }),
    savedImport({ translations: {}, language: '' }), savedImport({ language: 'FR' }),
    savedImport({ translations: { EN: [] } }), savedImport({ translations: { EN: { title: 1 } } }),
    savedImport({ translations: { EN: { ' padded ': 'x' } } }),
    savedImport({ translations: { 'invalid code': {} } }),
    savedImport({ translations: { EN: { title: 'x'.repeat(20001) } } }),
    savedImport({ translations: { EN: { ['x'.repeat(201)]: 'x' } } }),
    savedImport({ translations: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`en-${i}`, {}])) }),
    savedImport({ translations: { EN: Object.fromEntries(Array.from({ length: 10001 }, (_, i) => [`k${i}`, ''])) } }),
    savedImport({ translations: { EN: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, '語'.repeat(20000)])) } }),
    { ...savedImport(), lastUsedAt: 123 }];
  for (const record of invalid) {
    app.send({ ...request, record });
    assert.equal(app.messages.at(-1).ok, false);
  }
  for (const action of ['save', 'forget', 'forget-all']) {
    app.send({ ...request, action, fileId: 'file-b', record: savedImport() });
    assert.equal(app.messages.at(-1).ok, false);
  }
  const count = app.messages.length;
  for (const extra of [{ requestId: 0 }, { requestId: '1' }, { action: 'other' }]) {
    app.send({ ...request, ...extra });
  }
  assert.equal(app.messages.length, count);
  assert.equal(storageWrites, 0);
});

test('corrupt saved data and storage exceptions fail without exposing storage contents', () => {
  const request = { type: 'saved-import-request', requestId: 1, action: 'load', protocolVersion: 1, fileId: 'file-a', record: savedImport() };
  for (const stored of [
    '{',
    JSON.stringify({ version: 1, name: 'x.json', text: 'null', language: '' }),
    JSON.stringify({ version: 2, name: 'x.json', language: 'EN', translations: { EN: { a: '1' } } }),
    JSON.stringify({ version: 2, name: 'x.json', language: 'EN', translations: { EN: { a: '1' } }, lastUsedAt: -1 }),
    'x'.repeat(6 * 1024 * 1024 + 8193)
  ]) {
    const app = runtime(undefined, { localStorage: { getItem: () => stored } });
    app.send(request);
    assert.equal(app.messages.at(-1).ok, false);
    assert.equal(app.messages.at(-1).record, undefined);
  }
  const fail = () => { throw new Error('sensitive storage error'); };
  const app = runtime(undefined, { localStorage: { getItem: fail, setItem: fail, removeItem: fail, getKeys: fail } });
  for (const action of ['load', 'save', 'forget', 'forget-all']) {
    app.send({ ...request, action });
    assert.equal(app.messages.at(-1).ok, false);
    assert.doesNotMatch(app.messages.at(-1).error, /sensitive/);
  }
});

test('storage accepts byte boundary, literal prototype keys, and migrates legacy v1 BOM records', () => {
  const { storage, localStorage } = createMockStorage();
  const app = runtime(undefined, { localStorage });
  const protoDict = JSON.parse('{"EN":{"__proto__":"literal","toString":"also literal"}}');
  const maxEntries = ['"__proto__":"literal"', '"toString":"also literal"'];
  const chunk = 'a'.repeat(20000);
  for (let i = 0; i < 52; i++) maxEntries.push(`"p${i}":"${chunk}"`);
  const baseJson = `{"EN":{${maxEntries.join(',')},"tail":""}}`;
  const remaining = 1024 * 1024 - Buffer.byteLength(baseJson);
  const maxDict = JSON.parse(`{"EN":{${maxEntries.join(',')},"tail":"${'b'.repeat(remaining)}"}}`);
  assert.equal(Buffer.byteLength(JSON.stringify(maxDict)), 1024 * 1024);
  const record = savedImport({ translations: maxDict });
  app.send({ type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a', record });
  assert.equal(app.messages.at(-1).ok, true);
  app.send({ type: 'saved-import-request', requestId: 2, action: 'load', protocolVersion: 1 });
  const loaded = app.messages.at(-1).record;
  assert.deepEqual(loaded, record);
  assert.equal(Object.prototype.hasOwnProperty.call(loaded.translations.EN, '__proto__'), true);
  assert.equal(loaded.translations.EN['__proto__'], 'literal');

  // Legacy v1 record with BOM and whitespace decodes cleanly and compacts in place to v2.
  const legacyText = '\uFEFF' + JSON.stringify(protoDict, null, 2) + ' '.repeat(2048);
  const legacyRaw = JSON.stringify({ version: 1, name: 'legacy.json', text: legacyText, language: 'EN' });
  storage.set('localization.saved-import.v1:file-a', legacyRaw);
  app.send({ type: 'saved-import-request', requestId: 3, action: 'load', protocolVersion: 1 });
  assert.equal(app.messages.at(-1).ok, true);
  assert.deepEqual(app.messages.at(-1).record, {
    version: 2, name: 'legacy.json', language: 'EN', translations: protoDict
  });
  const migratedRaw = storage.get('localization.saved-import.v1:file-a');
  assert.ok(migratedRaw.length < legacyRaw.length);
  const migrated = JSON.parse(migratedRaw);
  assert.equal(migrated.version, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(migrated, 'text'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(migrated.translations.EN, '__proto__'), true);

  // Read-only storage still succeeds on legacy v1 load even when in-place migration write fails.
  const readOnlyApp = runtime(undefined, {
    localStorage: {
      getItem: () => legacyRaw,
      setItem() { throw new Error('read-only'); }
    }
  });
  readOnlyApp.send({ type: 'saved-import-request', requestId: 4, action: 'load', protocolVersion: 1 });
  assert.equal(readOnlyApp.messages.at(-1).ok, true);
  assert.deepEqual(readOnlyApp.messages.at(-1).record, {
    version: 2, name: 'legacy.json', language: 'EN', translations: protoDict
  });
});

test('compact v2 storage avoids double-JSON-encoding inflation on quote-heavy dictionaries', () => {
  const { storage, localStorage } = createMockStorage();
  const app = runtime(undefined, { localStorage });
  const entries = {};
  for (let i = 0; i < 400; i++) {
    entries[`key.${i}`] = `Line "1"\nLine \\2\\ "quoted" ${i}`;
  }
  const translations = { EN: entries };
  const prettyText = JSON.stringify(translations, null, 2);
  const legacyEncodedSize = Buffer.byteLength(JSON.stringify({
    version: 1, name: 'quotes.json', text: prettyText, language: 'EN'
  }));
  app.send({
    type: 'saved-import-request',
    requestId: 1,
    action: 'save',
    fileId: 'file-a',
    record: { version: 2, name: 'quotes.json', language: 'EN', translations }
  });
  assert.equal(app.messages.at(-1).ok, true);
  const storedRaw = storage.get('localization.saved-import.v1:file-a');
  const compactSize = Buffer.byteLength(storedRaw);
  const rawCompactDictSize = Buffer.byteLength(JSON.stringify(translations));
  assert.ok(compactSize < rawCompactDictSize + 200,
    `expected compact v2 overhead < 200 bytes, got ${compactSize - rawCompactDictSize}`);
  assert.ok(compactSize < legacyEncodedSize * 0.75,
    `expected compact v2 (${compactSize}) to be significantly smaller than legacy v1 (${legacyEncodedSize})`);
});

test('cross-file storage enforces the 1.5 MiB byte budget with true LRU eviction and preserves unrelated keys', () => {
  const { storage, localStorage } = createMockStorage([
    ['unrelated.plugin.setting', 'keep-me']
  ]);
  const makeBigRecord = (label, targetBytes) => {
    const chunk = 'x'.repeat(10000);
    const count = Math.floor(targetBytes / 10020);
    const map = {};
    for (let i = 0; i < count; i++) map[`${label}.${i}`] = chunk;
    return { version: 2, name: `${label}.json`, language: 'EN', translations: { EN: map } };
  };
  const appA = runtime(undefined, { localStorage, currentFile: { id: 'file-a', pages: [] } });
  const appB = runtime(undefined, { localStorage, currentFile: { id: 'file-b', pages: [] } });
  const appC = runtime(undefined, { localStorage, currentFile: { id: 'file-c', pages: [] } });

  // Save file-a (~600 KiB) and file-b (~600 KiB): both fit within 1.5 MiB.
  appA.send({ type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a', record: makeBigRecord('a', 600 * 1024) });
  appB.send({ type: 'saved-import-request', requestId: 2, action: 'save', fileId: 'file-b', record: makeBigRecord('b', 600 * 1024) });
  assert.equal(appA.messages.at(-1).ok, true);
  assert.equal(appB.messages.at(-1).ok, true);
  assert.equal(storage.has('localization.saved-import.v1:file-a'), true);
  assert.equal(storage.has('localization.saved-import.v1:file-b'), true);

  // Loading file-a refreshes its recency so file-b becomes the LRU victim.
  appA.send({ type: 'saved-import-request', requestId: 3, action: 'load', protocolVersion: 1, fileId: 'file-a' });
  assert.equal(appA.messages.at(-1).ok, true);

  // Saving file-c (~600 KiB) exceeds 1.5 MiB -> evicts file-b, keeps file-a, file-c, and unrelated key.
  appC.send({ type: 'saved-import-request', requestId: 4, action: 'save', fileId: 'file-c', record: makeBigRecord('c', 600 * 1024) });
  assert.equal(appC.messages.at(-1).ok, true);
  assert.equal(storage.has('localization.saved-import.v1:file-a'), true);
  assert.equal(storage.has('localization.saved-import.v1:file-b'), false);
  assert.equal(storage.has('localization.saved-import.v1:file-c'), true);
  assert.equal(storage.get('unrelated.plugin.setting'), 'keep-me');

  let totalBytes = 0;
  for (const [k, v] of storage.entries()) {
    if (k.startsWith('localization.saved-import.v1:')) {
      totalBytes += Buffer.byteLength(k) + Buffer.byteLength(v);
    }
  }
  assert.ok(totalBytes <= 1536 * 1024, `expected total <= 1.5 MiB, got ${totalBytes}`);
});

test('cross-file storage caps file count at 20 and evicts corrupt and legacy v1 entries first', () => {
  const { storage, localStorage } = createMockStorage([
    ['localization.saved-import.v1:corrupt-file', '{not-json'],
    ['localization.saved-import.v1:legacy-file', JSON.stringify({
      version: 1, name: 'old.json', text: '{"EN":{"a":"1"}}', language: 'EN'
    })]
  ]);
  for (let i = 1; i <= 20; i++) {
    const id = `file-${String(i).padStart(2, '0')}`;
    const app = runtime(undefined, { localStorage, currentFile: { id, pages: [] } });
    app.send({
      type: 'saved-import-request',
      requestId: i,
      action: 'save',
      fileId: id,
      record: savedImport({ name: `${id}.json` })
    });
    assert.equal(app.messages.at(-1).ok, true);
  }
  assert.equal(storage.size, 20);
  assert.equal(storage.has('localization.saved-import.v1:corrupt-file'), false);
  assert.equal(storage.has('localization.saved-import.v1:legacy-file'), false);
  assert.equal(storage.has('localization.saved-import.v1:file-01'), true);
  assert.equal(storage.has('localization.saved-import.v1:file-20'), true);

  // Saving a 21st v2 file evicts file-01 (oldest v2).
  const app21 = runtime(undefined, { localStorage, currentFile: { id: 'file-21', pages: [] } });
  app21.send({
    type: 'saved-import-request',
    requestId: 21,
    action: 'save',
    fileId: 'file-21',
    record: savedImport({ name: 'file-21.json' })
  });
  assert.equal(app21.messages.at(-1).ok, true);
  assert.equal(storage.size, 20);
  assert.equal(storage.has('localization.saved-import.v1:file-01'), false);
  assert.equal(storage.has('localization.saved-import.v1:file-02'), true);
  assert.equal(storage.has('localization.saved-import.v1:file-21'), true);
});

test('reopening the newest single saved file performs no redundant storage writes', () => {
  const { storage, localStorage } = createMockStorage();
  let writes = 0;
  const countedStorage = {
    ...localStorage,
    setItem(key, value) { writes++; return localStorage.setItem(key, value); }
  };
  const app = runtime(undefined, { localStorage: countedStorage });
  app.send({ type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a', record: savedImport() });
  assert.equal(writes, 1);
  app.send({ type: 'saved-import-request', requestId: 2, action: 'load', protocolVersion: 1 });
  assert.equal(app.messages.at(-1).ok, true);
  assert.equal(writes, 1, 'loading sole v2 entry should not rewrite storage');
});

test('QuotaExceededError evicts older entries to fit while non-quota errors preserve other files', () => {
  const storage = new Map();
  let quotaCap = 900 * 1024;
  let forceNonQuotaError = false;
  const totalStored = () => Array.from(storage.entries())
    .reduce((sum, [k, v]) => sum + Buffer.byteLength(k) + Buffer.byteLength(v), 0);
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    getKeys: () => Array.from(storage.keys()),
    removeItem: key => storage.delete(key),
    setItem(key, value) {
      if (forceNonQuotaError) throw new Error('Storage access denied');
      const existing = storage.has(key) ? Buffer.byteLength(key) + Buffer.byteLength(storage.get(key)) : 0;
      const next = totalStored() - existing + Buffer.byteLength(key) + Buffer.byteLength(value);
      if (next > quotaCap) {
        const error = new Error('QuotaExceededError');
        error.name = 'QuotaExceededError';
        throw error;
      }
      storage.set(key, value);
    }
  };
  const makeRecord = (label, bytes) => {
    const map = {};
    const chunk = 'y'.repeat(10000);
    for (let i = 0; i < Math.floor(bytes / 10020); i++) map[`${label}.${i}`] = chunk;
    return { version: 2, name: `${label}.json`, language: 'EN', translations: { EN: map } };
  };
  const appA = runtime(undefined, { localStorage, currentFile: { id: 'file-a', pages: [] } });
  const appB = runtime(undefined, { localStorage, currentFile: { id: 'file-b', pages: [] } });
  const appC = runtime(undefined, { localStorage, currentFile: { id: 'file-c', pages: [] } });

  appA.send({ type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a', record: makeRecord('a', 400 * 1024) });
  appB.send({ type: 'saved-import-request', requestId: 2, action: 'save', fileId: 'file-b', record: makeRecord('b', 400 * 1024) });
  assert.equal(storage.size, 2);

  // Under the 1.5 MiB plugin budget, but exceeds the 900 KiB host origin quota -> evicts file-a and succeeds.
  appC.send({ type: 'saved-import-request', requestId: 3, action: 'save', fileId: 'file-c', record: makeRecord('c', 400 * 1024) });
  assert.equal(appC.messages.at(-1).ok, true);
  assert.equal(storage.has('localization.saved-import.v1:file-a'), false);
  assert.equal(storage.has('localization.saved-import.v1:file-b'), true);
  assert.equal(storage.has('localization.saved-import.v1:file-c'), true);

  // A non-quota storage error must not evict file-b or file-c.
  forceNonQuotaError = true;
  const appD = runtime(undefined, { localStorage, currentFile: { id: 'file-d', pages: [] } });
  appD.send({ type: 'saved-import-request', requestId: 4, action: 'save', fileId: 'file-d', record: savedImport() });
  assert.equal(appD.messages.at(-1).ok, false);
  assert.equal(storage.has('localization.saved-import.v1:file-b'), true);
  assert.equal(storage.has('localization.saved-import.v1:file-c'), true);
});

test('forget-all clears all saved imports including corrupt entries while preserving unrelated keys', () => {
  const { storage, localStorage } = createMockStorage([
    ['localization.saved-import.v1:file-b', JSON.stringify({ version: 1, name: 'b.json', text: '{"EN":{}}', language: '' })],
    ['localization.saved-import.v1:file-corrupt', '{bad'],
    ['other.plugin.key', 'preserve-me']
  ]);
  const app = runtime(undefined, { localStorage });
  app.send({ type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a', record: savedImport() });
  assert.equal(storage.size, 4);

  app.send({ type: 'saved-import-request', requestId: 2, action: 'forget-all', fileId: 'file-a' });
  assert.equal(app.messages.at(-1).ok, true);
  assert.deepEqual(Array.from(storage.entries()), [['other.plugin.key', 'preserve-me']]);

  // Without getKeys, forget-all fails cleanly rather than falsely claiming all files were cleared.
  const noKeysApp = runtime(undefined, {
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }
  });
  noKeysApp.send({ type: 'saved-import-request', requestId: 3, action: 'forget-all', fileId: 'file-a' });
  assert.equal(noKeysApp.messages.at(-1).ok, false);
});

test('applying translations for another design file performs no writes', () => {
  let writes = 0;
  const layer = { name: 'i18n.login.title', get characters() { return 'Original'; },
    set characters(value) { writes++; } };
  const app = runtime([page(layer)]);
  assert.equal(app.apply({ fileId: 'file-b' }).ok, false);
  assert.equal(app.apply({ fileId: undefined }).ok, false);
  assert.equal(writes, 0);
});

test('apply results echo request IDs on success and every error path', () => {
  const app = runtime();
  assert.equal(app.apply({ requestId: 41 }).requestId, 41);
  for (const extra of [{ language: 'bad code' }, { scope: 'bad' },
    { translations: null }, { translations: { ES: { title: 1 } } }, { fileId: 'other' }]) {
    const result = app.apply({ requestId: 42, ...extra });
    assert.equal(result.ok, false);
    assert.equal(result.requestId, 42);
  }
  assert.equal(runtime(undefined, { currentFile: null }).apply({ requestId: 43 }).requestId, 43);
  assert.equal(runtime([{ findShapes() { throw new Error('Failed'); } }]).apply({ requestId: 44 }).requestId, 44);
});

test('design context snapshots expose only validated file and page IDs', () => {
  const currentPage = page();
  const app = runtime([currentPage]);
  app.send({ type: 'design-context-request', requestId: 9 });
  assert.deepEqual(app.messages.at(-1), {
    type: 'design-context-result', requestId: 9, ok: true,
    fileId: 'file-a', pageId: currentPage.id
  });
  const count = app.messages.length;
  for (const requestId of [undefined, 0, '9']) {
    app.send({ type: 'design-context-request', requestId });
  }
  assert.equal(app.messages.length, count);

  app.penpot.currentPage = null;
  app.send({ type: 'design-context-request', requestId: 10 });
  assert.equal(app.messages.at(-1).ok, false);
  assert.equal(app.messages.at(-1).fileId, undefined);
  assert.equal(app.messages.at(-1).pageId, undefined);
});

test('page-scoped apply rejects a stale captured page while file scope remains stable', async () => {
  const firstLayer = text('i18n.login.title');
  const secondLayer = text('i18n.login.title');
  const firstPage = page(firstLayer);
  const secondPage = page(secondLayer);
  const app = runtime([firstPage, secondPage]);
  app.penpot.currentPage = secondPage;
  const rejected = app.apply({ pageId: firstPage.id });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /Page changed while reading translations/);
  assert.equal(firstLayer.characters, 'Original');
  assert.equal(secondLayer.characters, 'Original');
  assert.equal(app.history.length, 0);

  const applied = await app.apply({ requestId: 2, scope: 'file', pageId: firstPage.id });
  assert.equal(applied.changed, 2);
  assert.equal(firstLayer.characters, 'Hola');
  assert.equal(secondLayer.characters, 'Hola');
});

test('missing or malformed apply request IDs cause no writes or replies', () => {
  let writes = 0;
  const layer = { name: 'i18n.login.title', get characters() { return 'Original'; },
    set characters(value) { writes++; } };
  const app = runtime([page(layer)]);
  for (const requestId of [undefined, null, '1', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    app.apply({ requestId });
  }
  assert.equal(writes, 0);
  assert.equal(app.messages.length, 0);
});

test('RTL language and script codes apply direction and smart alignment, then LTR restores it', () => {
  for (const language of ['ar', 'AR-EG', 'ckb', 'dv', 'fa', 'he', 'ps', 'sd', 'ug', 'ur', 'yi',
    'az-Arab', 'aa-Hebr', 'aa-Thaa', 'aa-Nkoo', 'aa-Adlm', 'aa-Rohg', 'aa-Syrc', 'aa-Mand']) {
    const layer = rtlText();
    const app = runtime([page(layer)]);
    const result = app.apply({ language, translations: { [language]: { 'login.title': 'RTL' } } });
    assert.equal(result.rtl, true, language);
    assert.equal(result.styled, 1, language);
    assert.equal(layer.direction, 'rtl', language);
    assert.equal(layer.align, 'right', language);
  }

  const layer = rtlText('i18n.login.title', 'Original', 'center');
  const app = runtime([page(layer)]);
  app.apply({ language: 'ar', translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(layer.align, 'center');
  const repeated = app.apply({ requestId: 2, language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(repeated.styled, 0);
  const ltr = app.apply({ requestId: 3, language: 'EN',
    translations: { EN: { 'login.title': 'Hello' } } });
  assert.equal(ltr.rtl, false);
  assert.equal(ltr.styled, 1);
  assert.equal(layer.direction, 'ltr');
  assert.equal(layer.align, 'center');
});

test('RTL style conflicts and mixed styles never overwrite external style changes', () => {
  const layer = rtlText();
  const app = runtime([page(layer)]);
  app.apply({ language: 'ar', translations: { ar: { 'login.title': 'مرحبا' } } });
  layer.align = 'center';
  const conflict = app.apply({ requestId: 2, language: 'ar',
    translations: { ar: { 'login.title': 'أهلا' } } });
  assert.equal(conflict.changed, 1);
  assert.equal(conflict.styleConflicts, 1);
  assert.equal(layer.align, 'center');

  const mixed = rtlText('i18n.login.title', 'مرحبا');
  mixed.direction = 'mixed';
  const skipped = runtime([page(mixed)]).apply({ language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(skipped.skipped, 1);
  assert.equal(skipped.styled, 0);
});

test('RTL metadata failures prevent style writes', () => {
  let direction = 'ltr';
  let styleWrites = 0;
  const layer = { id: 'metadata-failure', name: 'i18n.login.title', characters: 'Original',
    get direction() { return direction; },
    set direction(value) { styleWrites++; direction = value; },
    align: 'left', getPluginData: () => '',
    setPluginData() { throw new Error('metadata unavailable'); } };
  const result = runtime([page(layer)]).apply({ language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(result.changed, 1);
  assert.equal(result.styled, 0);
  assert.equal(result.failed, 1);
  assert.equal(styleWrites, 0);
  assert.equal(direction, 'ltr');
});

test('metadata-first pending state safely retries a partial RTL style write', () => {
  const data = new Map();
  let direction = 'ltr';
  let align = 'left';
  let failAlign = true;
  const layer = { id: 'partial-style', name: 'i18n.login.title', characters: 'Original',
    get direction() { return direction; }, set direction(value) { direction = value; },
    get align() { return align; }, set align(value) {
      if (failAlign) throw new Error('alignment unavailable');
      align = value;
    },
    getPluginData: key => data.get(key) || '',
    setPluginData: (key, value) => data.set(key, value) };
  const app = runtime([page(layer)]);
  const partial = app.apply({ language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(partial.failed, 1);
  assert.equal(direction, 'rtl');
  assert.equal(align, 'left');
  assert.match(data.get('localization.rtl.v1'), /pending-rtl/);

  failAlign = false;
  const retried = app.apply({ requestId: 2, language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(retried.styleConflicts, 0);
  assert.equal(retried.styled, 1);
  assert.equal(align, 'right');
  assert.doesNotMatch(data.get('localization.rtl.v1'), /pending-/);
});

test('unsupported optional flex values are skipped instead of written', () => {
  let paddingWrites = 0;
  const rootShape = { id: 'root' };
  const flex = { dir: 'column', alignItems: undefined,
    get leftPadding() { return undefined; },
    set leftPadding(value) { paddingWrites++; throw new Error(`invalid ${value}`); },
    get rightPadding() { return undefined; },
    set rightPadding(value) { paddingWrites++; throw new Error(`invalid ${value}`); } };
  const board = withPluginData({ id: 'optional-flex', x: 0, width: 100,
    parent: rootShape, children: [], flex, isComponentInstance: () => false });
  const layoutPage = { id: 'optional-flex-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return [board];
      if (criteria.type === 'text') return [];
      if (criteria.type === 'board') return [board];
      return [];
    },
    getShapeById(id) { return id === board.id ? board : null; } };

  const app = runtime([layoutPage]);
  const result = app.switchDirection('rtl');

  assert.equal(result.failed, 0);
  assert.equal(result.mirrored, 0);
  assert.equal(result.layoutSkipped, 1);
  assert.equal(result.layoutUnsupported, 1);
  assert.equal(result.layoutSubtreesSkipped, 0);
  assert.equal(paddingWrites, 0);
  assert.equal(app.errors.length, 0);
});

test('unsupported flex fields are reported alongside supported updates', () => {
  const rootShape = { id: 'root' };
  const flex = { dir: 'row', alignItems: 'start', leftPadding: undefined,
    rightPadding: undefined };
  const board = withPluginData({ id: 'partial-flex', x: 0, width: 100,
    parent: rootShape, children: [], flex, isComponentInstance: () => false });
  const layoutPage = { id: 'partial-flex-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return [board];
      if (criteria.type === 'text') return [];
      if (criteria.type === 'board') return [board];
      return [];
    },
    getShapeById(id) { return id === board.id ? board : null; } };

  const result = runtime([layoutPage]).switchDirection('rtl');

  assert.equal(result.mirrored, 1);
  assert.equal(flex.dir, 'row-reverse');
  assert.equal(result.layoutSkipped, 1);
  assert.equal(result.layoutUnsupported, 1);
});

test('row flex mirroring swaps start/end justifyContent, preserves non-directional values, and reverses cleanly', () => {
  const rootShape = { id: 'root-row-justify' };
  const startFlex = { dir: 'row', justifyContent: 'start', leftPadding: 32, rightPadding: 8 };
  const endFlex = { dir: 'row', justifyContent: 'end', leftPadding: 10, rightPadding: 10 };
  let centerWrites = 0;
  const centerFlex = {
    dir: 'row',
    get justifyContent() { return 'space-between'; },
    set justifyContent(_value) { centerWrites++; },
    leftPadding: 0,
    rightPadding: 0
  };
  let invalidWrites = 0;
  const invalidFlex = {
    dir: 'row',
    get justifyContent() { return 'unsupported-value'; },
    set justifyContent(_value) { invalidWrites++; },
    leftPadding: 4,
    rightPadding: 12
  };
  const boards = [
    withPluginData({ id: 'row-start', x: 0, width: 400, parent: rootShape, children: [], flex: startFlex, isComponentInstance: () => false }),
    withPluginData({ id: 'row-end', x: 0, width: 400, parent: rootShape, children: [], flex: endFlex, isComponentInstance: () => false }),
    withPluginData({ id: 'row-center', x: 0, width: 400, parent: rootShape, children: [], flex: centerFlex, isComponentInstance: () => false }),
    withPluginData({ id: 'row-invalid', x: 0, width: 400, parent: rootShape, children: [], flex: invalidFlex, isComponentInstance: () => false })
  ];
  const layoutPage = {
    id: 'row-justify-page',
    root: rootShape,
    findShapes(criteria) {
      if (!criteria) return boards;
      if (criteria.type === 'text') return [];
      if (criteria.type === 'board') return boards;
      return [];
    },
    getShapeById(id) { return boards.find(board => board.id === id) || null; }
  };

  const app = runtime([layoutPage]);
  const rtlResult = app.switchDirection('rtl');
  assert.equal(rtlResult.ok, true);
  assert.equal(rtlResult.failed, 0);
  assert.equal(rtlResult.mirrored, 4);
  assert.equal(rtlResult.layoutUnsupported, 1);
  assert.equal(startFlex.dir, 'row-reverse');
  assert.equal(startFlex.justifyContent, 'end');
  assert.equal(startFlex.leftPadding, 8);
  assert.equal(startFlex.rightPadding, 32);
  assert.equal(endFlex.dir, 'row-reverse');
  assert.equal(endFlex.justifyContent, 'start');
  assert.equal(centerFlex.dir, 'row-reverse');
  assert.equal(centerWrites, 0);
  assert.equal(invalidFlex.dir, 'row-reverse');
  assert.equal(invalidFlex.leftPadding, 12);
  assert.equal(invalidFlex.rightPadding, 4);
  assert.equal(invalidWrites, 0);

  // Switch back to LTR restores start/end justifyContent cleanly.
  const ltrResult = app.switchDirection('ltr');
  assert.equal(ltrResult.ok, true);
  assert.equal(startFlex.dir, 'row');
  assert.equal(startFlex.justifyContent, 'start');
  assert.equal(startFlex.leftPadding, 32);
  assert.equal(startFlex.rightPadding, 8);
  assert.equal(endFlex.dir, 'row');
  assert.equal(endFlex.justifyContent, 'end');

  // Switch to RTL again and verify durable Restore reverts justifyContent to baseline.
  app.switchDirection('rtl');
  assert.equal(startFlex.justifyContent, 'end');
  const restored = app.restore();
  assert.equal(restored.ok, true);
  assert.equal(startFlex.dir, 'row');
  assert.equal(startFlex.justifyContent, 'start');
  assert.equal(endFlex.dir, 'row');
  assert.equal(endFlex.justifyContent, 'end');
});

test('one rejected layout property does not block supported properties on the same shape', () => {
  const data = new Map();
  let dir = 'row';
  let leftPadding = 4;
  let rightPadding = 12;
  const flex = {
    get dir() { return dir; },
    set dir(value) { throw new Error(`unsupported ${value}`); },
    get leftPadding() { return leftPadding; },
    set leftPadding(value) { leftPadding = value; },
    get rightPadding() { return rightPadding; },
    set rightPadding(value) { rightPadding = value; }
  };
  const rootShape = { id: 'root' };
  const board = { id: 'partial-layout', x: 0, width: 100, parent: rootShape,
    children: [], flex, isComponentInstance: () => false,
    getPluginData: key => data.get(key) || '',
    setPluginData: (key, value) => data.set(key, value) };
  const layoutPage = { id: 'partial-layout-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return [board];
      if (criteria.type === 'text') return [];
      if (criteria.type === 'board') return [board];
      return [];
    },
    getShapeById(id) { return id === board.id ? board : null; } };

  const app = runtime([layoutPage]);
  const result = app.switchDirection('rtl');

  assert.equal(result.failed, 1);
  assert.equal(result.layoutFailed, 1);
  assert.equal(result.styleFailed, 0);
  assert.deepEqual(result.layoutFailureReasons, {
    alignment: 0, constraints: 0, flexDirection: 1, margins: 0,
    metadata: 0, padding: 0, position: 0, target: 0
  });
  assert.equal(result.mirrored, 1);
  assert.equal(result.layoutStateComplete, false);
  assert.equal(dir, 'row');
  assert.equal(leftPadding, 12);
  assert.equal(rightPadding, 4);
  assert.match(data.get('localization.rtl.v1'), /pending-rtl/);
  assert.deepEqual(app.errors,
    [['Some RTL layout updates were skipped (flexDirection: 1).']]);
});

test('invalid or unreadable RTL metadata does not block text updates or spam recovery scans', () => {
  const layer = rtlText();
  layer.getPluginData = () => '{invalid';
  const unreadable = rtlText();
  unreadable.getPluginData = () => { throw new Error('metadata unavailable'); };
  const app = runtime([page(layer, unreadable)]);

  const result = app.apply({ language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(result.changed, 2);
  assert.equal(result.styled, 0);
  assert.equal(result.styleConflicts, 2);
  assert.equal(result.styleMetadataConflicts, 2);
  assert.equal(layer.characters, 'مرحبا');
  assert.equal(unreadable.characters, 'مرحبا');

  app.send({ type: 'recovery-status-request', requestId: 9,
    fileId: 'file-a', scope: 'page' });
  assert.equal(app.messages.at(-1).ok, true);
  assert.equal(app.messages.at(-1).restoreAvailable, true,
    'session text recovery remains available');

  const restored = app.restore({ requestId: 10 });
  assert.equal(restored.restored, 2);
  assert.equal(restored.metadataConflicts, 2);
  assert.equal(restored.failed, 0);
  assert.equal(app.errors.length, 0);
});

test('managed RTL layout mirrors supported board contents and reverses idempotently', () => {
  const rootShape = { id: 'root' };
  const marginChild = withPluginData({ id: 'margin-child', x: 0, width: 20,
    constraintsHorizontal: 'left', layoutChild: { absolute: false, marginType: 'multiple',
      leftMargin: 4, rightMargin: 12, alignSelf: 'start' }, children: [], flipX: false,
    isComponentInstance: () => false });
  const flexBoard = withPluginData({ id: 'flex-board', x: 120, width: 100,
    constraintsHorizontal: 'right', parent: null, children: [marginChild],
    flex: { dir: 'column', alignItems: 'start', leftPadding: 8, rightPadding: 16 },
    isComponentInstance: () => false });
  marginChild.parent = flexBoard;
  const plainChild = withPluginData({ id: 'plain-child', x: 240, width: 40,
    constraintsHorizontal: 'left', children: [], flipX: false,
    isComponentInstance: () => false });
  const gridChild = withPluginData({ id: 'grid-child', x: 114, width: 10,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => false });
  const grid = withPluginData({ id: 'grid', x: 110, width: 40, constraintsHorizontal: 'left',
    grid: { dir: 'row' }, children: [gridChild], isComponentInstance: () => false });
  gridChild.parent = grid;
  const componentChild = withPluginData({ id: 'component-child', x: 124, width: 10,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => true,
    isComponentCopyInstance: () => true, isComponentMainInstance: () => false });
  const component = withPluginData({ id: 'component', x: 120, width: 20,
    constraintsHorizontal: 'left', children: [componentChild], isComponentInstance: () => true,
    isComponentCopyInstance: () => true, isComponentMainInstance: () => false });
  componentChild.parent = component;
  const mainComponentChild = withPluginData({ id: 'main-component-child', x: 144, width: 10,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => true,
    isComponentMainInstance: () => true });
  const mainComponent = withPluginData({ id: 'main-component', x: 140, width: 20,
    constraintsHorizontal: 'left', children: [mainComponentChild], isComponentInstance: () => true,
    isComponentMainInstance: () => true });
  mainComponentChild.parent = mainComponent;
  const board = withPluginData({ id: 'board', x: 100, width: 300, parent: rootShape,
    children: [flexBoard, plainChild, grid, component, mainComponent], isComponentInstance: () => false });
  flexBoard.parent = board;
  plainChild.parent = board;
  grid.parent = board;
  component.parent = board;
  mainComponent.parent = board;
  const label = rtlText('i18n.login.title');
  label.parent = board;
  const shapes = [
    board, flexBoard, marginChild, plainChild,
    grid, gridChild, component, componentChild, mainComponent, mainComponentChild, label
  ];
  const layoutPage = {
    id: 'layout-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return shapes;
      if (criteria.type === 'text') return [label];
      if (criteria.type === 'board') return [board, flexBoard, grid];
      return [];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; }
  };
  const app = runtime([layoutPage]);
  const rtl = app.switchDirection('rtl');
  assert.equal(rtl.layoutSkipped, 3);
  assert.equal(rtl.layoutSubtreesSkipped, 3);
  assert.equal(rtl.layoutUnsupported, 0);
  assert.ok(rtl.mirrored >= 5);
  assert.equal(board.x, 100, 'the top-level board stays fixed');
  assert.equal(flexBoard.x, 280);
  assert.equal(flexBoard.constraintsHorizontal, 'left');
  assert.equal(flexBoard.flex.dir, 'column');
  assert.equal(flexBoard.flex.alignItems, 'end');
  assert.equal(flexBoard.flex.leftPadding, 16);
  assert.equal(flexBoard.flex.rightPadding, 8);
  assert.equal(marginChild.layoutChild.leftMargin, 12);
  assert.equal(marginChild.layoutChild.rightMargin, 4);
  assert.equal(marginChild.layoutChild.alignSelf, 'end');
  assert.equal(plainChild.x, 220);
  assert.equal(plainChild.flipX, false);
  assert.equal(grid.x, 350, 'grid board outer position mirrors inside a supported parent');
  assert.equal(grid.constraintsHorizontal, 'right');
  assert.equal(gridChild.x, 114, 'grid internal subtree stays unchanged');
  assert.equal(gridChild.constraintsHorizontal, 'left');
  assert.equal(component.x, 360, 'component copy outer position mirrors inside a supported parent');
  assert.equal(component.constraintsHorizontal, 'right');
  assert.equal(componentChild.x, 124, 'component copy internal subtree stays unchanged');
  assert.equal(componentChild.constraintsHorizontal, 'left');
  assert.equal(mainComponent.x, 140, 'main component outer position stays unchanged');
  assert.equal(mainComponent.constraintsHorizontal, 'left');
  assert.equal(mainComponentChild.x, 144, 'main component internal subtree stays unchanged');

  const repeated = app.switchDirection('rtl', { requestId: 2 });
  assert.equal(repeated.mirrored, 0);
  const reversed = app.switchDirection('ltr', { requestId: 3 });
  assert.ok(reversed.mirrored >= 5);
  assert.equal(flexBoard.x, 120);
  assert.equal(flexBoard.flex.alignItems, 'start');
  assert.equal(plainChild.x, 240);
  assert.equal(grid.x, 110);
  assert.equal(grid.constraintsHorizontal, 'left');
  assert.equal(component.x, 120);
  assert.equal(component.constraintsHorizontal, 'left');
  assert.equal(mainComponent.x, 140);
  assert.equal(label.direction, 'ltr');
  assert.equal(label.characters, 'Original');
});

test('reapplying mirrored layout refreshes targets after baseline geometry changes', () => {
  const rootShape = { id: 'root' };
  const child = withPluginData({ id: 'resized-child', x: 20, width: 30,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => false });
  const board = withPluginData({ id: 'resized-board', x: 0, width: 200,
    parent: rootShape, children: [child], isComponentInstance: () => false });
  child.parent = board;
  const shapes = [board, child];
  const layoutPage = { id: 'resized-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return shapes;
      if (criteria.type === 'text') return [];
      if (criteria.type === 'board') return [board];
      return [];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; } };
  const app = runtime([layoutPage]);

  app.switchDirection('rtl');
  app.switchDirection('ltr', { requestId: 2 });
  child.width = 50;
  board.width = 300;
  const reapplied = app.switchDirection('rtl', { requestId: 3 });

  assert.equal(reapplied.layoutConflicts, 0);
  assert.equal(child.x, 230);
});

test('reapplying mirrored layout refreshes targets after mirrored geometry changes', () => {
  const rootShape = { id: 'root' };
  const child = withPluginData({ id: 'mirrored-resized-child', x: 20, width: 30,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => false });
  const board = withPluginData({ id: 'mirrored-resized-board', x: 0, width: 200,
    parent: rootShape, children: [child], isComponentInstance: () => false });
  child.parent = board;
  const shapes = [board, child];
  const layoutPage = { id: 'mirrored-resized-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return shapes;
      if (criteria.type === 'text') return [];
      if (criteria.type === 'board') return [board];
      return [];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; } };
  const app = runtime([layoutPage]);

  app.switchDirection('rtl');
  board.width = 300;
  child.width = 50;
  const reapplied = app.switchDirection('rtl', { requestId: 2 });

  assert.equal(reapplied.layoutConflicts, 0);
  assert.equal(child.x, 230);
});

test('durable RTL metadata is discoverable after reopening and Restore returns baselines', () => {
  const layer = rtlText();
  const first = runtime([page(layer)]);
  first.apply({ language: 'ar', translations: { ar: { 'login.title': 'مرحبا' } } });
  const reopened = runtime([page(layer)]);
  reopened.send({ type: 'recovery-status-request', requestId: 9,
    fileId: 'file-a', scope: 'page' });
  assert.equal(reopened.messages.at(-1).restoreAvailable, true);
  const restored = reopened.restore();
  assert.equal(restored.stylesRestored, 1);
  assert.equal(restored.restored, 0, 'text recovery remains session-only');
  assert.equal(layer.characters, 'مرحبا');
  assert.equal(layer.direction, 'ltr');
  assert.equal(layer.align, 'left');
});

test('externally changed mirrored geometry is reported and never overwritten', () => {
  const rootShape = { id: 'root' };
  const child = withPluginData({ id: 'child', x: 20, width: 30,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => false });
  const board = withPluginData({ id: 'board', x: 0, width: 200, parent: rootShape,
    children: [child], isComponentInstance: () => false });
  child.parent = board;
  const layoutPage = { id: 'layout-conflict-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return [board, child];
      if (criteria.type === 'text') return [];
      if (criteria.type === 'board') return [board];
      return [];
    },
    getShapeById(id) { return [board, child].find(shape => shape.id === id) || null; } };
  const app = runtime([layoutPage]);
  app.switchDirection('rtl');
  assert.equal(child.x, 150);
  child.x = 140;
  const result = app.switchDirection('ltr', { requestId: 2 });
  assert.equal(result.layoutConflicts, 1);
  assert.equal(child.x, 140);
});

test('direction rejects stale, malformed and cross-file requests without writes', () => {
  const layer = rtlText();
  const current = page(layer);
  const other = page(rtlText());
  const app = runtime([current, other]);
  for (const request of [{ direction: 'mixed' }, { pageId: undefined }, { pageId: other.id },
    { fileId: 'another-file' }, { scope: 'selection' }]) {
    assert.equal(app.switchDirection('rtl', request).ok, false);
    assert.equal(layer.direction, 'ltr');
    assert.equal(layer.getPluginData('localization.rtl.v1'), '');
    assert.equal(current.getPluginData('localization.page-direction.v1'), '');
  }
  const replyCount = app.messages.length;
  app.switchDirection('rtl', { requestId: 0 });
  assert.equal(app.messages.length, replyCount);
  assert.deepEqual(app.history, []);
});

test('rejected page metadata prevents direction setters while other pages can switch', async () => {
  const layer = rtlText();
  const sibling = rtlText();
  const broken = withPluginData(page(layer));
  broken.setPluginData = () => { throw new Error('Page metadata rejected'); };
  const safe = page(sibling);
  const app = runtime([broken, safe]);
  const result = await app.switchDirection('rtl', { scope: 'file' });
  assert.equal(result.failedPages, 1);
  assert.equal(result.styled, 1);
  assert.equal(layer.direction, 'ltr');
  assert.equal(layer.getPluginData('localization.rtl.v1'), '');
  assert.equal(sibling.direction, 'rtl');
  assert.equal(safe.getPluginData('localization.page-direction.v1'), 'rtl');
  assert.deepEqual(app.history.map(([event]) => event), ['begin', 'finish', 'begin', 'finish']);
});

test('Restore after reopening returns a native RTL page to baseline and clears its chosen direction', () => {
  const layer = rtlText('Untagged', 'Original', 'right');
  layer.direction = 'rtl';
  const current = page(layer);
  const app = runtime([current]);
  assert.equal(app.switchDirection('ltr').styled, 1);
  assert.deepEqual([layer.direction, layer.align], ['ltr', 'left']);
  const reopened = runtime([current]);
  assert.equal(reopened.restore().stylesRestored, 1);
  assert.deepEqual([layer.direction, layer.align, layer.characters], ['rtl', 'right', 'Original']);
  assert.equal(current.getPluginData('localization.page-direction.v1'), 'auto');
  reopened.send({ type: 'recovery-status-request', requestId: 3, fileId: 'file-a', scope: 'page' });
  assert.equal(reopened.messages.at(-1).direction, 'rtl');
  assert.equal(reopened.messages.at(-1).restoreAvailable, false);
});

test('an unset direction stays recoverable while the tagged text still translates', () => {
  const layer = rtlText();
  layer.direction = null;
  let directionWrites = 0;
  Object.defineProperty(layer, 'direction', {
    get() { return null; },
    set() { directionWrites++; }
  });
  const app = runtime([page(layer)]);
  const switched = app.switchDirection('rtl');
  assert.equal(switched.styleUnsupported, 1);
  assert.equal(switched.styled, 0);
  app.restore();
  const applied = app.apply({ language: 'ar', translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(applied.changed, 1);
  assert.equal(applied.styleUnsupported, 1);
  assert.equal(directionWrites, 0);
  assert.equal(layer.getPluginData('localization.rtl.v1'), '');
  assert.equal(app.restore().restored, 1);
  assert.equal(layer.characters, 'Original');
});

test('silently rejected shape metadata prevents writes or leaves confirmed recovery pending', () => {
  const initialRejected = rtlText();
  initialRejected.setPluginData = () => {};
  const finalRejected = rtlText();
  const setData = finalRejected.setPluginData;
  finalRejected.setPluginData = (key, value) => {
    if (JSON.parse(value).textStyle.active !== 'rtl') setData(key, value);
  };
  const current = page(initialRejected, finalRejected);
  const app = runtime([current]);
  const result = app.switchDirection('rtl');
  assert.equal(result.styleFailed, 2);
  assert.equal(result.styled, 1);
  assert.equal(result.layoutStateComplete, false);
  assert.deepEqual([initialRejected.direction, initialRejected.align], ['ltr', 'left']);
  assert.equal(initialRejected.getPluginData('localization.rtl.v1'), '');
  assert.deepEqual([finalRejected.direction, finalRejected.align], ['rtl', 'right']);
  assert.match(finalRejected.getPluginData('localization.rtl.v1'), /pending-rtl/);
  assert.equal(app.restore().stylesRestored, 1);
  assert.deepEqual([finalRejected.direction, finalRejected.align], ['ltr', 'left']);
});

function boardPage(board, ...descendants) {
  const root = { id: fixtureId('root'), x: 0 };
  board.parent = root;
  const shapes = [board, ...descendants];
  return { root, findShapes(criteria) {
    if (!criteria) return shapes;
    return criteria.type === 'board' ? [board] : descendants.filter(shape => shape.name);
  }, getShapeById(id) { return shapes.find(shape => shape.id === id) || null; } };
}

test('nested reflection uses parent-relative positions for both direction reversal and Restore', () => {
  const child = withPluginData({ id: fixtureId('child'), x: 30, width: 10,
    constraintsHorizontal: 'left' });
  let innerX = 20;
  const inner = withPluginData({ id: fixtureId('board'), width: 80, children: [child],
    constraintsHorizontal: 'left', get x() { return innerX; },
    set x(value) { child.x += value - innerX; innerX = value; } });
  const outer = withPluginData({ id: fixtureId('board'), x: 0, width: 200, children: [inner] });
  inner.parent = outer;
  child.parent = inner;
  const current = boardPage(outer, inner, child);
  const app = runtime([current]);
  const rtl = app.switchDirection('rtl');
  assert.equal(rtl.layoutConflicts, 0);
  assert.deepEqual([outer.x, inner.x, child.x], [0, 100, 160]);
  assert.equal(app.switchDirection('ltr').layoutConflicts, 0);
  assert.deepEqual([outer.x, inner.x, child.x], [0, 20, 30]);
  app.switchDirection('rtl');
  const reopened = runtime([current]);
  const restored = reopened.restore();
  assert.equal(restored.layoutsRestored, 2);
  assert.equal(restored.layoutConflicts, 0);
  assert.deepEqual([outer.x, inner.x, child.x], [0, 20, 30]);
});

test('reversing a partial margin swap recovers asymmetry even when the current values match', () => {
  let rightMargin = 15;
  let rejectRight = true;
  const margins = { absolute: false, marginType: 'multiple', leftMargin: 5,
    get rightMargin() { return rightMargin; },
    set rightMargin(value) {
      if (rejectRight) throw new Error('rejected margin');
      rightMargin = value;
    } };
  const child = withPluginData({ id: fixtureId('child'), layoutChild: margins });
  const board = withPluginData({ id: fixtureId('board'), x: 0, width: 200,
    flex: { dir: 'row', leftPadding: 0, rightPadding: 0 }, children: [child] });
  child.parent = board;
  const app = runtime([boardPage(board, child)]);
  assert.equal(app.switchDirection('rtl').layoutFailed, 1);
  assert.deepEqual([margins.leftMargin, margins.rightMargin], [15, 15]);
  rejectRight = false;
  const reversed = app.switchDirection('ltr');
  assert.equal(reversed.layoutFailed, 0);
  assert.equal(reversed.layoutConflicts, 0);
  assert.deepEqual([margins.leftMargin, margins.rightMargin], [5, 15]);
});

test('retry or reversal of an incomplete page switch preserves the source layout for untouched shapes', () => {
  for (const direction of ['ltr', 'rtl']) {
    const child = withPluginData({ id: fixtureId('child'), x: 20, width: 30,
      constraintsHorizontal: 'left' });
    const setData = child.setPluginData;
    child.setPluginData = () => {};
    const label = rtlText();
    const board = withPluginData({ id: fixtureId('board'), x: 0, width: 200, children: [child] });
    child.parent = board;
    const current = boardPage(board, child, label);
    const app = runtime([current]);
    assert.equal(app.switchDirection('rtl').layoutFailed, 1);
    assert.equal(child.x, 20);
    assert.equal(current.getPluginData('localization.page-direction.v1'), 'pending:ltr:rtl');

    child.setPluginData = setData;
    const reopened = runtime([current]);
    const next = reopened.switchDirection(direction);
    assert.equal(next.layoutStateComplete, true);
    assert.equal(child.x, direction === 'rtl' ? 150 : 20);
    assert.equal(label.direction, direction);
    assert.equal(current.getPluginData('localization.page-direction.v1'), direction);
  }
});

test('file scope activates targets before writing and clears only successfully restored page directions', async () => {
  const layers = [rtlText(), rtlText(), rtlText()];
  const pages = layers.map(layer => page(layer));
  const activeId = () => app.penpot.currentPage?.id;
  const navigated = [];
  const app = runtime(pages, { async openPage(id) {
    navigated.push(id);
    if (id === pages[2].id) throw new Error('page unavailable');
    this.currentPage = pages.find(page => page.id === id);
  } });
  for (const [index, layer] of layers.entries()) {
    let direction = layer.direction;
    Object.defineProperty(layer, 'direction', {
      get() { return direction; },
      set(value) {
        assert.equal(activeId(), pages[index].id);
        direction = value;
      }
    });
  }

  const switched = await app.switchDirection('rtl', { scope: 'file' });
  assert.equal(switched.failedPages, 1);
  assert.equal(switched.styled, 2);
  assert.deepEqual(layers.map(layer => layer.direction), ['rtl', 'rtl', 'ltr']);
  assert.deepEqual(pages.map(page => page.getPluginData('localization.page-direction.v1')), ['rtl', 'rtl', '']);
  assert.deepEqual(navigated, [pages[1].id, pages[2].id, pages[0].id]);
  assert.equal(activeId(), pages[0].id);
  assert.deepEqual(app.history.map(([event]) => event), ['begin', 'finish', 'begin', 'finish']);

  layers[0].align = 'center';
  const restored = await app.restore({ scope: 'file' });
  assert.equal(restored.styleConflicts, 1);
  assert.equal(restored.stylesRestored, 1);
  assert.deepEqual(layers.map(layer => layer.direction), ['rtl', 'ltr', 'ltr']);
  assert.deepEqual(pages.map(page => page.getPluginData('localization.page-direction.v1')), ['rtl', 'auto', '']);
  assert.equal(activeId(), pages[0].id);
});

test('a file change during activation stops remaining writes and a second mutation cannot interleave', async () => {
  const first = rtlText(), second = rtlText();
  const pages = [page(first), page(second)];
  const foreign = page(rtlText());
  let finishNavigation;
  const app = runtime(pages, { openPage() {
    return new Promise(resolve => { finishNavigation = resolve; });
  } });
  const pending = app.switchDirection('rtl', { scope: 'file' });
  const rejected = app.apply({ requestId: 2 });
  assert.match(rejected.error, /in progress/);
  app.penpot.currentPage = foreign;
  app.penpot.currentFile = { id: 'foreign', pages: [foreign] };
  finishNavigation();
  await pending;
  const result = app.messages.find(message => message.type === 'direction-result');
  assert.equal(result.failedPages, 1);
  assert.equal(result.styled, 1);
  assert.equal(second.direction, 'ltr');
  assert.equal(pages[1].getPluginData('localization.page-direction.v1'), '');
  assert.equal(app.penpot.currentPage, foreign);
  assert.deepEqual(app.history.map(([event]) => event), ['begin', 'finish']);
});

test('nested siblings reflect against a stable origin when their group bounds reflow', () => {
  const left = withPluginData({ id: fixtureId('left'), x: 20, width: 20, constraintsHorizontal: 'left' });
  const right = withPluginData({ id: fixtureId('right'), x: 70, width: 30, constraintsHorizontal: 'right' });
  const group = withPluginData({ id: fixtureId('group'), children: [left, right],
    constraintsHorizontal: 'left',
    get x() { return Math.min(left.x, right.x); },
    set x(value) {
      const delta = value - this.x;
      left.x += delta;
      right.x += delta;
    },
    get width() { return Math.max(left.x + left.width, right.x + right.width) - this.x; }
  });
  const outer = withPluginData({ id: fixtureId('board'), x: 0, width: 300, children: [group] });
  group.parent = outer;
  left.parent = group;
  right.parent = group;
  const current = boardPage(outer, left, right, group);
  const app = runtime([current]);
  const switched = app.switchDirection('rtl');
  assert.equal(switched.layoutConflicts, 0);
  assert.deepEqual([group.x, left.x, right.x], [200, 260, 200]);
  assert.equal(runtime([current]).restore().layoutConflicts, 0);
  assert.deepEqual([group.x, left.x, right.x], [20, 20, 70]);
});

test('Restore continues to read absolute positions recorded by older versions', () => {
  const child = withPluginData({ id: fixtureId('child'), x: 250, width: 30,
    constraintsHorizontal: 'right' });
  const board = withPluginData({ id: fixtureId('board'), x: 100, width: 200, children: [child] });
  child.parent = board;
  child.setPluginData('localization.rtl.v1', JSON.stringify({ version: 1, layout: {
    active: 'rtl', baseline: { x: 120, constraintsHorizontal: 'left' },
    rtlTarget: { x: 250, constraintsHorizontal: 'right' },
    lastWritten: { x: 250, constraintsHorizontal: 'right' }
  } }));
  const app = runtime([boardPage(board, child)]);
  assert.equal(app.restore().layoutsRestored, 1);
  assert.deepEqual([child.x, child.constraintsHorizontal], [120, 'left']);
});

test('layout fields added while at baseline are mirrored on the next RTL switch and restored cleanly', () => {
  const flexChild = withPluginData({ id: fixtureId('child'),
    layoutChild: { absolute: false, marginType: 'simple', leftMargin: 0, rightMargin: 0, alignSelf: 'center' } });
  const flexBoard = withPluginData({ id: fixtureId('board'), x: 20, width: 100,
    constraintsHorizontal: 'center',
    flex: { dir: 'column', alignItems: 'start', leftPadding: 0, rightPadding: 0 },
    children: [flexChild] });
  const plainChild = withPluginData({ id: fixtureId('child'), x: 20, width: 30,
    constraintsHorizontal: 'center', children: [] });
  const outer = withPluginData({ id: fixtureId('board'), x: 0, width: 200,
    children: [flexBoard, plainChild] });
  flexBoard.parent = outer;
  flexChild.parent = flexBoard;
  plainChild.parent = outer;
  const app = runtime([boardPage(outer, flexBoard, flexChild, plainChild)]);

  assert.equal(app.switchDirection('rtl').layoutConflicts, 0);
  assert.equal(app.switchDirection('ltr', { requestId: 2 }).layoutConflicts, 0);
  assert.equal(JSON.parse(flexBoard.getPluginData('localization.rtl.v1')).layout.active, 'baseline');

  // Add new asymmetric layout fields while back at baseline.
  flexBoard.flex.leftPadding = 4;
  flexBoard.flex.rightPadding = 16;
  flexChild.layoutChild.marginType = 'multiple';
  flexChild.layoutChild.leftMargin = 6;
  flexChild.layoutChild.rightMargin = 18;
  flexChild.layoutChild.alignSelf = 'start';
  plainChild.constraintsHorizontal = 'left';

  const nextRtl = app.switchDirection('rtl', { requestId: 3 });
  assert.equal(nextRtl.failed, 0);
  assert.equal(nextRtl.layoutConflicts, 0);
  assert.deepEqual([flexBoard.flex.leftPadding, flexBoard.flex.rightPadding], [16, 4]);
  assert.deepEqual([flexChild.layoutChild.leftMargin, flexChild.layoutChild.rightMargin,
    flexChild.layoutChild.alignSelf], [18, 6, 'end']);
  assert.deepEqual([plainChild.x, plainChild.constraintsHorizontal], [150, 'right']);

  const reversed = app.switchDirection('ltr', { requestId: 4 });
  assert.equal(reversed.layoutConflicts, 0);
  assert.deepEqual([flexBoard.flex.leftPadding, flexBoard.flex.rightPadding], [4, 16]);
  assert.deepEqual([flexChild.layoutChild.leftMargin, flexChild.layoutChild.rightMargin,
    flexChild.layoutChild.alignSelf], [6, 18, 'start']);
  assert.deepEqual([plainChild.x, plainChild.constraintsHorizontal], [20, 'left']);

  app.switchDirection('rtl', { requestId: 5 });
  const restored = app.restore({ requestId: 6 });
  assert.equal(restored.layoutConflicts, 0);
  assert.deepEqual([flexBoard.flex.leftPadding, flexBoard.flex.rightPadding], [4, 16]);
  assert.deepEqual([flexChild.layoutChild.leftMargin, flexChild.layoutChild.rightMargin,
    flexChild.layoutChild.alignSelf], [6, 18, 'start']);
  assert.deepEqual([plainChild.x, plainChild.constraintsHorizontal], [20, 'left']);
});

test('changing column flex to row flex or removing flex at baseline does not fail or mutate row alignItems', () => {
  const flex = { dir: 'column', alignItems: 'start', leftPadding: 0, rightPadding: 0 };
  const nestedFlex = { dir: 'column', alignItems: 'start', leftPadding: 0, rightPadding: 0 };
  const nested = withPluginData({ id: fixtureId('nested'), x: 20, width: 60,
    constraintsHorizontal: 'left', flex: nestedFlex, children: [] });
  const board = withPluginData({ id: fixtureId('board'), x: 0, width: 200,
    flex, children: [nested] });
  nested.parent = board;
  const app = runtime([boardPage(board, nested)]);

  app.switchDirection('rtl');
  assert.equal(flex.alignItems, 'end');
  assert.equal(nestedFlex.alignItems, 'end');
  app.switchDirection('ltr', { requestId: 2 });
  assert.equal(flex.alignItems, 'start');
  assert.equal(nestedFlex.alignItems, 'start');

  // Switch column flex to row flex on top-level board and remove flex on nested board while at baseline.
  flex.dir = 'row';
  nested.flex = null;

  const rtl = app.switchDirection('rtl', { requestId: 3 });
  assert.equal(rtl.failed, 0);
  assert.equal(rtl.layoutFailed, 0);
  assert.equal(rtl.layoutConflicts, 0);
  assert.equal(flex.dir, 'row-reverse');
  assert.equal(flex.alignItems, 'start', 'row alignItems is vertical and must not be mutated');
  assert.deepEqual([nested.x, nested.constraintsHorizontal], [20, 'left'],
    'nested flex child with removed flex has no mirrorable fields while parent is flex');

  assert.equal(app.switchDirection('ltr', { requestId: 4 }).failed, 0);
  assert.equal(flex.dir, 'row');
  assert.equal(flex.alignItems, 'start');

  // Removing flex on the top-level board leaves no mirrorable fields on board and mirrors nested as a plain child.
  board.flex = null;
  const withoutFlex = app.switchDirection('rtl', { requestId: 5 });
  assert.equal(withoutFlex.failed, 0);
  assert.equal(withoutFlex.layoutFailed, 0);
  assert.equal(withoutFlex.layoutConflicts, 0);
  assert.deepEqual([nested.x, nested.constraintsHorizontal], [120, 'right']);
  assert.equal(app.switchDirection('ltr', { requestId: 6 }).failed, 0);
  assert.deepEqual([nested.x, nested.constraintsHorizontal], [20, 'left']);
  assert.equal(app.errors.length, 0);
});

test('reversing text direction returns textStyle to baseline so later manual edits do not conflict', () => {
  const ltrLayer = rtlText('Untagged', 'Hello', 'left');
  const rtlLayer = rtlText('Untagged RTL', 'مرحبا', 'right');
  rtlLayer.direction = 'rtl';
  const app = runtime([page(ltrLayer, rtlLayer)]);

  // Native LTR: LTR -> RTL -> LTR returns active to baseline.
  app.switchDirection('rtl');
  assert.deepEqual([ltrLayer.direction, ltrLayer.align], ['rtl', 'right']);
  assert.equal(JSON.parse(ltrLayer.getPluginData('localization.rtl.v1')).textStyle.active, 'rtl');
  app.switchDirection('ltr', { requestId: 2 });
  assert.deepEqual([ltrLayer.direction, ltrLayer.align], ['ltr', 'left']);
  assert.equal(JSON.parse(ltrLayer.getPluginData('localization.rtl.v1')).textStyle.active, 'baseline');

  // Native RTL: RTL -> LTR -> RTL returns active to baseline.
  assert.deepEqual([rtlLayer.direction, rtlLayer.align], ['ltr', 'left']);
  assert.equal(JSON.parse(rtlLayer.getPluginData('localization.rtl.v1')).textStyle.active, 'ltr');
  app.switchDirection('rtl', { requestId: 3 });
  assert.deepEqual([rtlLayer.direction, rtlLayer.align], ['rtl', 'right']);
  assert.equal(JSON.parse(rtlLayer.getPluginData('localization.rtl.v1')).textStyle.active, 'baseline');
  app.switchDirection('ltr', { requestId: 4 });
  assert.equal(JSON.parse(ltrLayer.getPluginData('localization.rtl.v1')).textStyle.active, 'baseline');

  // Manual alignment edit while at baseline on native LTR layer succeeds on next RTL switch.
  ltrLayer.align = 'center';
  const reRtl = app.switchDirection('rtl', { requestId: 5 });
  assert.equal(reRtl.styleConflicts, 0);
  assert.deepEqual([ltrLayer.direction, ltrLayer.align], ['rtl', 'center']);

  // External edit while actively mirrored (not at baseline) is still rejected as a conflict.
  ltrLayer.align = 'left';
  const conflict = app.switchDirection('ltr', { requestId: 6 });
  assert.equal(conflict.styleConflicts, 1);
  assert.deepEqual([ltrLayer.direction, ltrLayer.align], ['rtl', 'left']);

  // Manual direction edit while at baseline rebases cleanly in the opposite direction.
  const flipped = rtlText('Manual flip', 'Hello', 'left');
  const flippedApp = runtime([page(flipped)]);
  flippedApp.switchDirection('rtl');
  flippedApp.switchDirection('ltr', { requestId: 2 });
  flipped.direction = 'rtl';
  flipped.align = 'right';
  const toLtr = flippedApp.switchDirection('ltr', { requestId: 3 });
  assert.equal(toLtr.styleConflicts, 0);
  assert.equal(toLtr.styled, 1);
  assert.deepEqual([flipped.direction, flipped.align], ['ltr', 'left']);
  assert.equal(flippedApp.restore({ requestId: 4 }).stylesRestored, 1);
  assert.deepEqual([flipped.direction, flipped.align], ['rtl', 'right']);
});

test('layout baselineDirection stays consistent across partial Restore, full Restore, and reparenting at baseline', () => {
  const edited = withPluginData({ id: fixtureId('edited'), x: 20, width: 30,
    constraintsHorizontal: 'left', children: [] });
  const untouched = withPluginData({ id: fixtureId('untouched'), x: 20, width: 30,
    constraintsHorizontal: 'left', children: [] });
  const boardA = withPluginData({ id: fixtureId('board-a'), x: 0, width: 200,
    children: [edited, untouched] });
  const boardB = withPluginData({ id: fixtureId('board-b'), x: 300, width: 200, children: [] });
  edited.parent = boardA;
  untouched.parent = boardA;
  const root = { id: fixtureId('root'), x: 0 };
  boardA.parent = root;
  boardB.parent = root;
  const shapes = [boardA, boardB, edited, untouched];
  const multiBoardPage = { root,
    findShapes(criteria) {
      if (!criteria) return shapes;
      return criteria.type === 'board' ? [boardA, boardB] : [];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; } };
  const app = runtime([multiBoardPage]);

  // Partial Restore leaves page-direction="rtl" while untouched returns to its LTR baseline.
  app.switchDirection('rtl');
  assert.deepEqual([edited.x, untouched.x], [150, 150]);
  edited.x = 140;
  const partialRestore = app.restore({ requestId: 2 });
  assert.equal(partialRestore.layoutConflicts, 1);
  assert.equal(partialRestore.layoutsRestored, 1);
  assert.equal(untouched.x, 20);
  assert.equal(multiBoardPage.getPluginData('localization.page-direction.v1'), 'rtl');

  // Switching to LTR must keep untouched at its LTR baseline instead of flipping it to RTL.
  const toLtr = app.switchDirection('ltr', { requestId: 3 });
  assert.equal(toLtr.layoutConflicts, 1);
  assert.equal(untouched.x, 20);

  // Reparenting untouched while at baseline does not trigger a stale parentId conflict.
  boardA.children = [edited];
  boardB.children = [untouched];
  untouched.parent = boardB;
  untouched.x = 320;
  const toRtl = app.switchDirection('rtl', { requestId: 4 });
  assert.equal(toRtl.layoutConflicts, 1, 'only the externally edited shape conflicts');
  assert.equal(untouched.x, 450);

  // After a full Restore on a board-only page (auto direction), Switch to LTR mirrors from current geometry.
  const soloChild = withPluginData({ id: fixtureId('solo'), x: 20, width: 30,
    constraintsHorizontal: 'left', children: [] });
  const soloBoard = withPluginData({ id: fixtureId('solo-board'), x: 0, width: 200, children: [soloChild] });
  soloChild.parent = soloBoard;
  const soloApp = runtime([boardPage(soloBoard, soloChild)]);
  soloApp.switchDirection('rtl');
  assert.equal(soloChild.x, 150);
  soloApp.restore({ requestId: 2 });
  assert.equal(soloChild.x, 20);
  const mirrorToLtr = soloApp.switchDirection('ltr', { requestId: 3 });
  assert.equal(mirrorToLtr.layoutConflicts, 0);
  assert.equal(soloChild.x, 150);
  assert.equal(soloApp.restore({ requestId: 4 }).layoutsRestored, 1);
  assert.equal(soloChild.x, 20);
});

test('non-finite child geometry is isolated per shape without aborting later boards or leaving pending page state', () => {
  const root = { id: fixtureId('root'), x: 0 };
  const badChild = withPluginData({ id: fixtureId('bad-child'), x: Number.NaN, width: 30,
    constraintsHorizontal: 'left', children: [] });
  const infChild = withPluginData({ id: fixtureId('inf-child'), x: 10, width: Number.POSITIVE_INFINITY,
    constraintsHorizontal: 'right', children: [] });
  const siblingChild = withPluginData({ id: fixtureId('sibling'), x: 20, width: 30,
    constraintsHorizontal: 'left', children: [] });
  const boardA = withPluginData({ id: fixtureId('board-a'), x: 0, width: 200, parent: root,
    children: [badChild, infChild, siblingChild] });
  badChild.parent = boardA;
  infChild.parent = boardA;
  siblingChild.parent = boardA;

  const laterChild = withPluginData({ id: fixtureId('later'), x: 320, width: 40,
    constraintsHorizontal: 'left', children: [] });
  const boardB = withPluginData({ id: fixtureId('board-b'), x: 300, width: 200, parent: root,
    children: [laterChild] });
  laterChild.parent = boardB;

  const label = rtlText();
  const shapes = [boardA, badChild, infChild, siblingChild, boardB, laterChild, label];
  const multiBoardPage = { root,
    findShapes(criteria) {
      if (!criteria) return shapes;
      if (criteria.type === 'board') return [boardA, boardB];
      return [label];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; } };
  const app = runtime([multiBoardPage]);

  const rtl = app.switchDirection('rtl');
  assert.equal(rtl.failedPages, 0);
  assert.equal(rtl.failed, 0);
  assert.equal(rtl.layoutFailed, 0);
  assert.equal(rtl.layoutUnsupported, 2);
  assert.equal(rtl.layoutSkipped, 2);
  assert.equal(rtl.layoutStateComplete, true);
  assert.equal(multiBoardPage.getPluginData('localization.page-direction.v1'), 'rtl');
  assert.equal(Number.isNaN(badChild.x), true);
  assert.equal(badChild.constraintsHorizontal, 'left');
  assert.equal(infChild.x, 10);
  assert.equal(infChild.constraintsHorizontal, 'right');
  assert.deepEqual([siblingChild.x, siblingChild.constraintsHorizontal], [150, 'right']);
  assert.deepEqual([laterChild.x, laterChild.constraintsHorizontal], [440, 'right']);
  assert.equal(label.direction, 'rtl');

  const restored = app.restore({ requestId: 2 });
  assert.equal(restored.failedPages, 0);
  assert.equal(restored.layoutConflicts, 0);
  assert.equal(restored.layoutsRestored, 2);
  assert.deepEqual([siblingChild.x, siblingChild.constraintsHorizontal], [20, 'left']);
  assert.deepEqual([laterChild.x, laterChild.constraintsHorizontal], [320, 'left']);
  assert.equal(label.direction, 'ltr');
  assert.equal(multiBoardPage.getPluginData('localization.page-direction.v1'), 'auto');
});

test('page-level layout traversal error aborts that page without partial writes or pending direction', () => {
  const root = { id: fixtureId('root'), x: 0 };
  const childA = withPluginData({ id: fixtureId('child-a'), x: 20, width: 30,
    constraintsHorizontal: 'left', children: [] });
  const boardA = withPluginData({ id: fixtureId('board-a'), x: 0, width: 200, parent: root,
    children: [childA] });
  childA.parent = boardA;
  const boardB = withPluginData({ id: fixtureId('board-b'), x: 300, width: 200, parent: root,
    get children() { throw new Error('host traversal crash'); } });
  const label = rtlText();
  const shapes = [boardA, childA, boardB, label];
  const brokenPage = { root,
    findShapes(criteria) {
      if (!criteria) return shapes;
      if (criteria.type === 'board') return [boardA, boardB];
      return [label];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; } };
  const app = runtime([brokenPage]);

  const result = app.switchDirection('rtl');
  assert.equal(result.failedPages, 1);
  assert.equal(result.mirrored, 0);
  assert.equal(result.styled, 0);
  assert.equal(childA.x, 20);
  assert.equal(childA.constraintsHorizontal, 'left');
  assert.equal(label.direction, 'ltr');
  assert.equal(brokenPage.getPluginData('localization.page-direction.v1'), '');
  assert.deepEqual(app.history, []);
});

test('sameRecord compares plain records regardless of key insertion order and rejects non-finite numbers', () => {
  const rtlMetadataSource = readFileSync(path.join(__dirname, '..', 'src', 'rtl-metadata.js'), 'utf8');
  const sandbox = {};
  vm.runInNewContext(rtlMetadataSource, sandbox);
  const { sameRecord } = sandbox;

  assert.equal(sameRecord({ x: 10, constraintsHorizontal: 'left' },
    { constraintsHorizontal: 'left', x: 10 }), true);
  assert.equal(sameRecord(
    { active: 'rtl', baseline: { parentOffsetX: 0.1 + 0.2, constraintsHorizontal: 'left' } },
    { baseline: { constraintsHorizontal: 'left', parentOffsetX: 0.3 }, active: 'rtl' }
  ), true);
  assert.equal(sameRecord({ parentOffsetX: 10 }, { parentOffsetX: 10.00005 }), true);
  assert.equal(sameRecord({ parentOffsetX: 10 }, { parentOffsetX: 10.001 }), false);
  assert.equal(sameRecord({ parentOffsetX: Number.NaN }, { parentOffsetX: Number.NaN }), false);
  assert.equal(sameRecord({ parentOffsetX: Number.POSITIVE_INFINITY },
    { parentOffsetX: Number.POSITIVE_INFINITY }), false);
  assert.equal(sameRecord({ toString: 'a' }, {}), false);
  assert.equal(sameRecord(['a', 'b'], ['a', 'b']), true);
  assert.equal(sameRecord(['a', 'b'], ['b', 'a']), false);

  // End-to-end metadata with reordered keys across baseline, rtlTarget, and lastWritten.
  const child = withPluginData({ id: fixtureId('child'), x: 150, width: 30,
    constraintsHorizontal: 'right', children: [] });
  const board = withPluginData({ id: fixtureId('board'), x: 0, width: 200, children: [child] });
  child.parent = board;
  child.setPluginData('localization.rtl.v1', JSON.stringify({
    version: 1,
    layout: {
      lastWritten: { constraintsHorizontal: 'right', parentOffsetX: 150 },
      rtlTarget: { constraintsHorizontal: 'right', parentOffsetX: 150 },
      baseline: { parentOffsetX: 20, constraintsHorizontal: 'left' },
      parentId: board.id,
      active: 'rtl'
    }
  }));
  const current = boardPage(board, child);
  current.setPluginData = withPluginData(current).setPluginData;
  current.setPluginData('localization.page-direction.v1', 'rtl');
  const app = runtime([current]);

  const idempotent = app.switchDirection('rtl');
  assert.equal(idempotent.failed, 0);
  assert.equal(idempotent.layoutConflicts, 0);
  assert.equal(idempotent.mirrored, 0);

  const restored = app.restore({ requestId: 2 });
  assert.equal(restored.failed, 0);
  assert.equal(restored.layoutConflicts, 0);
  assert.equal(restored.layoutsRestored, 1);
  assert.deepEqual([child.x, child.constraintsHorizontal], [20, 'left']);
});

test('fractional parent and child coordinates tolerate IEEE-754 drift without false readback failures or Restore conflicts', () => {
  let childX = 0.7;
  let constraintsHorizontal = 'left';
  let failConstraints = false;
  const child = withPluginData({
    id: fixtureId('frac-child'),
    width: 0.2,
    children: [],
    get x() { return childX; },
    // Simulate host subpixel rounding (6 decimal places, so 0.1 + 0.2 reads back as 0.3).
    set x(value) { childX = Math.round(value * 1e6) / 1e6; },
    get constraintsHorizontal() { return constraintsHorizontal; },
    set constraintsHorizontal(value) {
      if (failConstraints) throw new Error('constraints rejected');
      constraintsHorizontal = value;
    }
  });
  const board = withPluginData({ id: fixtureId('frac-board'), x: 0.1, width: 1.0, children: [child] });
  child.parent = board;
  const current = boardPage(board, child);
  const app = runtime([current]);

  // 0.1 + 0.2 = 0.30000000000000004 writes and reads back as 0.3 without readback failure.
  const rtl = app.switchDirection('rtl');
  assert.equal(rtl.failed, 0);
  assert.equal(rtl.layoutFailed, 0);
  assert.equal(rtl.layoutConflicts, 0);
  assert.equal(rtl.mirrored, 1);
  assert.equal(child.x, 0.3);
  assert.equal(child.constraintsHorizontal, 'right');
  assert.equal(current.getPluginData('localization.page-direction.v1'), 'rtl');

  // Moving the parent board by a fractional offset introducing 1-ULP drift does not break Restore.
  board.x = 0.1 + 0.2;
  childX = 0.5;
  const restored = app.restore({ requestId: 2 });
  assert.equal(restored.failed, 0);
  assert.equal(restored.layoutFailed, 0);
  assert.equal(restored.layoutConflicts, 0);
  assert.equal(restored.layoutsRestored, 1);
  assert.ok(Math.abs(child.x - (board.x + 0.6)) <= 1e-4);
  assert.equal(child.constraintsHorizontal, 'left');

  // Reversing to LTR after fractional parent movement also succeeds cleanly.
  board.x = 0.1;
  childX = 0.7;
  assert.equal(app.switchDirection('rtl', { requestId: 3 }).failed, 0);
  board.x = 0.1 + 0.2;
  childX = 0.5;
  const reversed = app.switchDirection('ltr', { requestId: 4 });
  assert.equal(reversed.failed, 0);
  assert.equal(reversed.layoutConflicts, 0);
  assert.equal(reversed.mirrored, 1);
  assert.ok(Math.abs(child.x - (board.x + 0.6)) <= 1e-4);

  // Genuine external edits beyond 1e-4 are still detected as layout conflicts.
  board.x = 0.1;
  childX = 0.7;
  assert.equal(app.switchDirection('rtl', { requestId: 5 }).failed, 0);
  childX = 0.31;
  const conflict = app.restore({ requestId: 6 });
  assert.equal(conflict.layoutConflicts, 1);
  assert.equal(conflict.layoutsRestored, 0);
  assert.equal(child.x, 0.31);

  // Retrying a pending-rtl shape whose parentOffsetX incurred IEEE-754 drift succeeds cleanly.
  childX = 0.7;
  constraintsHorizontal = 'left';
  child.setPluginData('localization.rtl.v1', '');
  current.setPluginData('localization.page-direction.v1', '');
  failConstraints = true;
  const partial = app.switchDirection('rtl', { requestId: 7 });
  assert.equal(partial.layoutFailed, 1);
  assert.equal(child.x, 0.3);
  assert.equal(child.constraintsHorizontal, 'left');
  failConstraints = false;
  board.x = 0.1 + 0.2;
  childX = 0.5;
  const retried = app.switchDirection('rtl', { requestId: 8 });
  assert.equal(retried.failed, 0);
  assert.equal(retried.layoutConflicts, 0);
  assert.equal(retried.layoutStateComplete, true);
  assert.equal(child.constraintsHorizontal, 'right');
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
    },
    get pendingCount() { return timers.size; }
  };
}

test('multi-page mutations suppress design-context-changed and return inline direction snapshots', async () => {
  const timers = createFakeTimers();
  const layers = [rtlText(), rtlText(), rtlText()];
  const pages = layers.map(layer => page(layer));
  const app = runtime(pages, {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    async openPage(id) {
      this.currentPage = pages.find(candidate => candidate.id === id);
      app.penpotEvents.pagechange?.(this.currentPage);
      app.penpotEvents.contentsave?.();
    }
  });

  // Queue a pending contentsave right before a mutation; starting the mutation must cancel it.
  app.penpotEvents.contentsave();
  assert.equal(timers.pendingCount, 1);

  const applied = await app.apply({
    requestId: 1,
    scope: 'file',
    language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } }
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, 3);
  assert.equal(applied.scopeDirection, 'mixed');
  assert.equal(applied.pageId, pages[0].id);
  timers.advance(1000);
  assert.equal(app.messages.filter(m => m.type === 'design-context-changed').length, 0);

  const switched = await app.switchDirection('rtl', { requestId: 2, scope: 'file' });
  assert.equal(switched.ok, true);
  assert.equal(switched.direction, 'rtl');
  assert.equal(switched.scopeDirection, 'rtl');
  assert.equal(switched.pageId, pages[0].id);
  timers.advance(1000);
  assert.equal(app.messages.filter(m => m.type === 'design-context-changed').length, 0);

  const restored = await app.restore({ requestId: 3, scope: 'file' });
  assert.equal(restored.ok, true);
  assert.equal(restored.restored, 3);
  assert.equal(restored.scopeDirection, 'ltr');
  assert.equal(restored.pageId, pages[0].id);
  timers.advance(1000);
  assert.equal(app.messages.filter(m => m.type === 'design-context-changed').length, 0);
});

test('async context drift during a multi-page mutation returns null direction snapshot without mid-mutation emissions', async () => {
  const timers = createFakeTimers();
  const first = rtlText(), second = rtlText();
  const pages = [page(first), page(second)];
  const foreign = page(rtlText());
  let finishNavigation;
  const app = runtime(pages, {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    openPage() {
      return new Promise(resolve => { finishNavigation = resolve; });
    }
  });
  const pending = app.switchDirection('rtl', { scope: 'file' });
  app.penpot.currentPage = foreign;
  app.penpot.currentFile = { id: 'foreign', pages: [foreign] };
  app.penpotEvents.filechange?.();
  app.penpotEvents.pagechange?.();
  app.penpotEvents.contentsave?.();
  finishNavigation();
  const result = await pending;
  timers.advance(1000);
  assert.equal(result.type, 'direction-result');
  assert.equal(result.ok, true);
  assert.equal(result.scopeDirection, null);
  assert.equal(result.pageId, null);
  assert.equal(app.messages.filter(m => m.type === 'design-context-changed').length, 0);
});

test('contentsave is debounced and rapid pagechange bursts are coalesced', async () => {
  const timers = createFakeTimers();
  const app = runtime([page(rtlText())], {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout
  });
  const contextEvents = () => app.messages.filter(m => m.type === 'design-context-changed');

  // Rapid contentsave burst resets the 250ms debounce timer and emits once.
  app.penpotEvents.contentsave();
  timers.advance(100);
  app.penpotEvents.contentsave();
  timers.advance(200);
  assert.equal(contextEvents().length, 0);
  timers.advance(50);
  assert.deepEqual(contextEvents(), [{ type: 'design-context-changed', reason: 'contentsave' }]);

  // A pending contentsave is superseded by pagechange, and synchronous pagechange bursts coalesce to 1.
  app.penpotEvents.contentsave();
  app.penpotEvents.pagechange();
  app.penpotEvents.pagechange();
  app.penpotEvents.filechange();
  await Promise.resolve();
  assert.equal(contextEvents().length, 2);
  assert.deepEqual(contextEvents().at(-1), { type: 'design-context-changed', reason: 'navigation' });

  // Additional pagechange events during the 100ms cooldown coalesce into one trailing emit.
  timers.advance(30);
  app.penpotEvents.pagechange();
  timers.advance(30);
  app.penpotEvents.pagechange();
  assert.equal(contextEvents().length, 2);
  timers.advance(40);
  assert.equal(contextEvents().length, 3);
  assert.deepEqual(contextEvents().at(-1), { type: 'design-context-changed', reason: 'navigation' });

  // Once quiet, the trailing cooldown expires without emitting again.
  timers.advance(500);
  assert.equal(contextEvents().length, 3);
});

test('non-array currentFile.pages during executeAcrossPages records page failures without hiding earlier writes', async () => {
  let firstCharacters = 'Original';
  let dropPagesOnWrite = false;
  let app;
  const firstLayer = {
    id: fixtureId('shape'),
    name: 'i18n.login.title',
    get characters() { return firstCharacters; },
    set characters(value) {
      firstCharacters = value;
      if (dropPagesOnWrite) app.penpot.currentFile.pages = null;
    }
  };
  const secondLayer = text('i18n.login.title', 'Original');
  const pages = [page(firstLayer), page(secondLayer)];
  app = runtime(pages);

  // Mid-run non-array pages during file-scoped Apply preserves page 1's write and reports page 2's failure.
  dropPagesOnWrite = true;
  const applied = await app.apply({ requestId: 1, scope: 'file' });
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, 1);
  assert.equal(applied.failedPages, 1);
  assert.equal(applied.scopeDirection, null);
  assert.equal(applied.pageId, null);
  assert.equal(firstCharacters, 'Hola');
  assert.equal(secondLayer.characters, 'Original');

  // Re-apply cleanly across both pages, then drop pages mid-run during file-scoped Restore.
  dropPagesOnWrite = false;
  app.penpot.currentFile.pages = pages;
  const appliedAll = await app.apply({ requestId: 2, scope: 'file' });
  assert.equal(appliedAll.ok, true);
  assert.equal(appliedAll.changed, 1);
  assert.equal(secondLayer.characters, 'Hola');

  dropPagesOnWrite = true;
  const restored = await app.restore({ requestId: 3, scope: 'file' });
  assert.equal(restored.ok, true);
  assert.equal(restored.restored, 1);
  assert.equal(restored.failedPages, 1);
  assert.equal(restored.restoreAvailable, true);
  assert.equal(restored.scopeDirection, null);
  assert.equal(restored.pageId, null);
  assert.equal(firstCharacters, 'Original');
  assert.equal(secondLayer.characters, 'Hola');
});

test('corrupt page direction metadata does not skip valid shape RTL restoration on that page', () => {
  const root = { id: fixtureId('root'), x: 0 };
  const child = withPluginData({ id: fixtureId('child'), x: 20, width: 30,
    constraintsHorizontal: 'left', children: [] });
  const board = withPluginData({ id: fixtureId('board'), x: 0, width: 200, parent: root,
    children: [child] });
  child.parent = board;
  const label = rtlText();
  const shapes = [board, child, label];
  const current = { root,
    findShapes(criteria) {
      if (!criteria) return shapes;
      if (criteria.type === 'board') return [board];
      return [label];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; } };
  const app = runtime([current]);

  const switched = app.switchDirection('rtl');
  assert.equal(switched.ok, true);
  assert.equal(switched.styled, 1);
  assert.equal(switched.mirrored, 1);
  assert.deepEqual([label.direction, label.align], ['rtl', 'right']);
  assert.deepEqual([child.x, child.constraintsHorizontal], [150, 'right']);

  // Corrupt the page direction value; Restore must still restore valid shapes while reporting the page failure.
  current.setPluginData('localization.page-direction.v1', 'sideways');
  const restored = app.restore({ requestId: 2 });
  assert.equal(restored.ok, true);
  assert.equal(restored.failedPages, 1);
  assert.equal(restored.stylesRestored, 1);
  assert.equal(restored.layoutsRestored, 1);
  assert.equal(restored.layoutStateComplete, false);
  assert.equal(restored.restoreAvailable, true);
  assert.deepEqual([label.direction, label.align], ['ltr', 'left']);
  assert.deepEqual([child.x, child.constraintsHorizontal], [20, 'left']);
  assert.equal(current.getPluginData('localization.page-direction.v1'), 'sideways');
});

test('silent no-op text setter does not create a recoveryJournal entry or enable Restore', () => {
  const noopLayer = {
    id: fixtureId('noop'),
    name: 'i18n.login.title',
    get characters() { return 'Original'; },
    set characters(_value) {}
  };
  const noopApp = runtime([page(noopLayer)]);
  const applied = noopApp.apply();
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, 0);
  assert.equal(applied.failed, 1);
  assert.equal(applied.restoreAvailable, false);

  const historyCountAfterApply = noopApp.history.length;
  const restored = noopApp.restore({ requestId: 2 });
  assert.equal(restored.ok, true);
  assert.equal(restored.targeted, 0);
  assert.equal(restored.restored, 0);
  assert.equal(restored.restoreAvailable, false);
  assert.equal(noopApp.history.length, historyCountAfterApply);

  // Readback failure after setter still records recovery conservatively.
  let throwReadback = false;
  let value = 'Original';
  const unreadableAfterWrite = {
    id: fixtureId('unreadable'),
    name: 'i18n.login.title',
    get characters() {
      if (throwReadback) throw new Error('readback failed');
      return value;
    },
    set characters(next) {
      value = next;
      if (next === 'Hola') throwReadback = true;
    }
  };
  const readbackApp = runtime([page(unreadableAfterWrite)]);
  const failedReadback = readbackApp.apply();
  assert.equal(failedReadback.changed, 0);
  assert.equal(failedReadback.failed, 1);
  assert.equal(failedReadback.restoreAvailable, true);
  throwReadback = false;
  const recovered = readbackApp.restore({ requestId: 2 });
  assert.equal(recovered.restored, 1);
  assert.equal(value, 'Original');
  assert.equal(recovered.restoreAvailable, false);

  // A later silent no-op preserves an existing recoveryJournal entry intact.
  let locked = false;
  let mutableText = 'Original';
  const lockingLayer = {
    id: fixtureId('locking'),
    name: 'i18n.login.title',
    get characters() { return mutableText; },
    set characters(next) { if (!locked) mutableText = next; }
  };
  const lockingApp = runtime([page(lockingLayer)]);
  assert.equal(lockingApp.apply().changed, 1);
  assert.equal(mutableText, 'Hola');
  locked = true;
  const noopSecond = lockingApp.apply({ requestId: 2, language: 'FR',
    translations: { FR: { 'login.title': 'Bonjour' } } });
  assert.equal(noopSecond.changed, 0);
  assert.equal(noopSecond.failed, 1);
  assert.equal(noopSecond.restoreAvailable, true);
  locked = false;
  const restoredLocking = lockingApp.restore({ requestId: 3 });
  assert.equal(restoredLocking.restored, 1);
  assert.equal(mutableText, 'Original');
  assert.equal(restoredLocking.restoreAvailable, false);
});

test('direction inference ignores unset layers and empty pages while preserving mixed detection', () => {
  const queryDirection = (app, scope = 'page', requestId = 1) => {
    app.send({ type: 'recovery-status-request', requestId, fileId: 'file-a', scope });
    return app.messages.at(-1).direction;
  };

  // LTR text layers plus an unset (null / undefined) direction layer still infer LTR.
  const ltrA = rtlText('i18n.login.title', 'Hello');
  const ltrB = rtlText('Untagged', 'World');
  const unsetNull = rtlText('UnsetNull', 'Plain');
  unsetNull.direction = null;
  const unsetUndefined = rtlText('UnsetUndefined', 'Plain');
  unsetUndefined.direction = undefined;
  const board = withPluginData({ id: fixtureId('board'), x: 0, width: 200 });
  const child = withPluginData({ id: fixtureId('child'), x: 20, width: 30,
    constraintsHorizontal: 'left', parent: board });
  board.children = [child];
  const ltrWithUnsetPage = boardPage(board, child, ltrA, ltrB, unsetNull, unsetUndefined);
  const unsetApp = runtime([ltrWithUnsetPage]);
  assert.equal(queryDirection(unsetApp, 'page', 1), 'ltr');
  // Switching to LTR recognizes the LTR baseline instead of mirroring from an unknown source.
  const keepLtr = unsetApp.switchDirection('ltr', { requestId: 2 });
  assert.equal(keepLtr.mirrored, 0);
  assert.equal(child.x, 20);
  assert.equal(unsetApp.restore({ requestId: 3 }).ok, true);

  // Language-applied RTL text on an unmirrored LTR layout remains mixed even with an unset layer.
  const applied = unsetApp.apply({ requestId: 4, language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } });
  assert.equal(applied.scopeDirection, 'mixed');
  assert.equal(queryDirection(unsetApp, 'page', 5), 'mixed');

  // Conflicting explicit directions and mixed layers remain mixed alongside unset layers.
  const rtlLayer = rtlText('Rtl', 'مرحبا', 'right');
  rtlLayer.direction = 'rtl';
  const mixedLayer = rtlText('Mixed', 'Text');
  mixedLayer.direction = 'mixed';
  assert.equal(queryDirection(runtime([page(rtlText(), rtlLayer, unsetNull)])), 'mixed');
  assert.equal(queryDirection(runtime([page(rtlText(), mixedLayer, unsetNull)])), 'mixed');
  assert.equal(queryDirection(runtime([page(unsetNull)])), 'unknown');

  // A mirrored layout page with zero text layers infers its mirrored direction rather than unknown.
  const mirroredBoard = withPluginData({ id: fixtureId('board'), x: 0, width: 200 });
  const mirroredChild = withPluginData({ id: fixtureId('child'), x: 150, width: 30,
    constraintsHorizontal: 'right', parent: mirroredBoard });
  mirroredChild.setPluginData('localization.rtl.v1', JSON.stringify({
    version: 1,
    layout: {
      active: 'rtl',
      baselineDirection: 'ltr',
      parentId: mirroredBoard.id,
      baseline: { parentOffsetX: 20, constraintsHorizontal: 'left' },
      rtlTarget: { parentOffsetX: 150, constraintsHorizontal: 'right' },
      lastWritten: { parentOffsetX: 150, constraintsHorizontal: 'right' }
    }
  }));
  mirroredBoard.children = [mirroredChild];
  assert.equal(queryDirection(runtime([boardPage(mirroredBoard, mirroredChild)])), 'rtl');

  const rtlBaselineChild = withPluginData({ id: fixtureId('child'), x: 20, width: 30,
    constraintsHorizontal: 'left', parent: mirroredBoard });
  rtlBaselineChild.setPluginData('localization.rtl.v1', JSON.stringify({
    version: 1,
    layout: {
      active: 'rtl',
      baselineDirection: 'rtl',
      parentId: mirroredBoard.id,
      baseline: { parentOffsetX: 150, constraintsHorizontal: 'right' },
      rtlTarget: { parentOffsetX: 20, constraintsHorizontal: 'left' },
      lastWritten: { parentOffsetX: 20, constraintsHorizontal: 'left' }
    }
  }));
  mirroredBoard.children = [rtlBaselineChild];
  assert.equal(queryDirection(runtime([boardPage(mirroredBoard, rtlBaselineChild)])), 'ltr');

  // Multi-page file scope ignores empty pages while keeping mixed and all-empty results accurate.
  const ltrOnlyPage = page(rtlText());
  const emptyCoverPage = page();
  const rtlOnlyPage = page(rtlLayer);
  assert.equal(queryDirection(runtime([ltrOnlyPage, emptyCoverPage]), 'file'), 'ltr');
  assert.equal(queryDirection(runtime([ltrOnlyPage, rtlOnlyPage, emptyCoverPage]), 'file'), 'mixed');
  assert.equal(queryDirection(runtime([emptyCoverPage, page()]), 'file'), 'unknown');
});

test('BCP-47 script subtags take precedence over base language and ignore non-script positions', () => {
  for (const language of ['ar-Latn', 'ar-Latn-EG', 'ug-Cyrl', 'fa-Latn', 'ar-afb-Latn',
    'en-x-arab', 'en-US-x-arab', 'en-u-co-arab', 'en-1996']) {
    const layer = rtlText();
    const app = runtime([page(layer)]);
    const result = app.apply({ language, translations: { [language]: { 'login.title': 'Text' } } });
    assert.equal(result.rtl, false, language);
    assert.equal(result.styled, 0, language);
    assert.equal(layer.direction, 'ltr', language);
    assert.equal(layer.align, 'left', language);
  }

  for (const language of ['en-Arab', 'az-Arab-IR', 'zh-yue-Arab',
    'ar-x-latn', 'ar-u-nu-latn', 'ar-EG-u-nu-latn']) {
    const layer = rtlText();
    const app = runtime([page(layer)]);
    const result = app.apply({ language, translations: { [language]: { 'login.title': 'RTL' } } });
    assert.equal(result.rtl, true, language);
    assert.equal(result.styled, 1, language);
    assert.equal(layer.direction, 'rtl', language);
    assert.equal(layer.align, 'right', language);
  }

  // Applying a Latin-script transliteration after Arabic restores the LTR text baseline.
  const layer = rtlText();
  const app = runtime([page(layer)]);
  assert.equal(app.apply({ requestId: 1, language: 'ar',
    translations: { ar: { 'login.title': 'مرحبا' } } }).rtl, true);
  assert.deepEqual([layer.direction, layer.align], ['rtl', 'right']);
  const transliterated = app.apply({ requestId: 2, language: 'ar-Latn',
    translations: { 'ar-Latn': { 'login.title': 'Marhaba' } } });
  assert.equal(transliterated.rtl, false);
  assert.equal(transliterated.styled, 1);
  assert.deepEqual([layer.direction, layer.align], ['ltr', 'left']);
});

test('unexpected host errors are replaced with generic plugin messages while intentional errors stay clear', async () => {
  // 1. Unexpected host Errors during context capture in recovery status, apply, switch-direction, and restore.
  const secretHostMessage = 'INTERNAL_PROXY_STATE file=SecretRoadmap page=PrivateBoard';
  const throwingFileRuntime = (throwAt) => {
    let fileReads = 0;
    let pagesReads = 0;
    const basePage = page(text('i18n.login.title'));
    const app = runtime([basePage]);
    const fileObj = {
      id: 'file-a',
      get pages() {
        pagesReads += 1;
        if (throwAt === 'pages-second' && pagesReads >= 2) {
          throw new Error(secretHostMessage);
        }
        return [basePage];
      }
    };
    if (throwAt === 'currentFile') {
      Object.defineProperty(app.penpot, 'currentFile', {
        enumerable: true,
        configurable: true,
        get() { throw new Error(secretHostMessage); }
      });
    } else if (throwAt === 'spoofedPluginError') {
      Object.defineProperty(app.penpot, 'currentFile', {
        enumerable: true,
        configurable: true,
        get() {
          const err = new Error(secretHostMessage);
          err.name = 'PluginError';
          throw err;
        }
      });
    } else {
      Object.defineProperty(app.penpot, 'currentFile', {
        enumerable: true,
        configurable: true,
        get() {
          fileReads += 1;
          if (throwAt === 'file-after-capture' && fileReads >= 2) {
            throw new Error(secretHostMessage);
          }
          return fileObj;
        }
      });
    }
    return { app, basePage };
  };

  // Recovery status context capture host error -> generic message.
  {
    const { app } = throwingFileRuntime('currentFile');
    app.send({ type: 'recovery-status-request', requestId: 10, fileId: 'file-a', scope: 'page' });
    const reply = app.messages.at(-1);
    assert.equal(reply.type, 'recovery-status-result');
    assert.equal(reply.requestId, 10);
    assert.equal(reply.ok, false);
    assert.equal(reply.error, 'Cannot inspect recovery state.');
    assert.doesNotMatch(reply.error, /INTERNAL_PROXY_STATE|SecretRoadmap/);
  }

  // Apply context capture host error and spoofed PluginError -> generic message.
  for (const mode of ['currentFile', 'spoofedPluginError']) {
    const { app } = throwingFileRuntime(mode);
    const reply = await app.apply({ requestId: 11 });
    assert.equal(reply.type, 'localization-result');
    assert.equal(reply.requestId, 11);
    assert.equal(reply.ok, false);
    assert.equal(reply.error, 'Localization failed.');
    assert.doesNotMatch(reply.error, /INTERNAL_PROXY_STATE|SecretRoadmap/);
    assert.deepEqual(app.errors, [['Localization failed.']]);
  }

  // Switch-direction context capture host error -> generic message.
  {
    const { app } = throwingFileRuntime('currentFile');
    const reply = await app.switchDirection('rtl', { requestId: 12 });
    assert.equal(reply.type, 'direction-result');
    assert.equal(reply.requestId, 12);
    assert.equal(reply.ok, false);
    assert.equal(reply.error, 'Localization failed.');
    assert.doesNotMatch(reply.error, /INTERNAL_PROXY_STATE|SecretRoadmap/);
  }

  // Restore context capture host error -> generic message.
  {
    const { app } = throwingFileRuntime('currentFile');
    const reply = await app.restore({ requestId: 13 });
    assert.equal(reply.type, 'restore-result');
    assert.equal(reply.requestId, 13);
    assert.equal(reply.ok, false);
    assert.equal(reply.error, 'Recovery failed.');
    assert.doesNotMatch(reply.error, /INTERNAL_PROXY_STATE|SecretRoadmap/);
    assert.deepEqual(app.errors, [['Recovery failed.']]);
  }

  // Unexpected host Error during execution/post-execution in apply and restore -> generic message and lock reset.
  {
    const { app } = throwingFileRuntime('pages-second');
    const reply = await app.apply({ requestId: 14, scope: 'file' });
    assert.equal(reply.ok, false);
    assert.equal(reply.error, 'Localization failed.');
    assert.doesNotMatch(reply.error, /INTERNAL_PROXY_STATE/);
  }
  {
    const { app } = throwingFileRuntime('file-after-capture');
    const reply = await app.restore({ requestId: 15 });
    assert.equal(reply.ok, false);
    assert.equal(reply.error, 'Recovery failed.');
    assert.doesNotMatch(reply.error, /INTERNAL_PROXY_STATE/);
  }

  // 2. Intentional PluginError validation and context errors preserve clear messages.
  const validApp = runtime([page(text('i18n.login.title'))]);
  validApp.send({ type: 'recovery-status-request', requestId: 20, fileId: 'file-a', scope: 'workspace' });
  assert.equal(validApp.messages.at(-1).error, 'Unsupported scope.');

  validApp.send({ type: 'recovery-status-request', requestId: 21, fileId: 'other-file', scope: 'page' });
  assert.equal(validApp.messages.at(-1).error, 'Design file changed. Reopen the plugin before continuing.');

  const invalidDict = await validApp.apply({ requestId: 22, translations: null });
  assert.equal(invalidDict.ok, false);
  assert.equal(invalidDict.error, 'Invalid translation dictionary.');

  const missingLang = await validApp.apply({ requestId: 23, language: 'DE' });
  assert.equal(missingLang.ok, false);
  assert.equal(missingLang.error, 'Missing translations for the selected language.');

  const invalidCode = await validApp.apply({ requestId: 24, language: '123', translations: { '123': { a: 'b' } } });
  assert.equal(invalidCode.ok, false);
  assert.equal(invalidCode.error, 'Invalid language code.');

  const invalidDir = await validApp.switchDirection('diagonal', { requestId: 25 });
  assert.equal(invalidDir.ok, false);
  assert.equal(invalidDir.error, 'Invalid direction or page context.');

  const stalePageSwitch = await validApp.switchDirection('rtl', { requestId: 26, pageId: 'other-page' });
  assert.equal(stalePageSwitch.ok, false);
  assert.equal(stalePageSwitch.error, 'Page changed. Review the scope and try again.');

  const wrongFileRestore = await validApp.restore({ requestId: 27, fileId: 'other-file' });
  assert.equal(wrongFileRestore.ok, false);
  assert.equal(wrongFileRestore.error, 'Design file changed. Reopen the plugin before continuing.');
});

test('shipped plugin/plugin.js runs in strict mode without leaking top-level globals', () => {
  const initialGlobals = {
    penpot: {
      ui: { open() {}, onMessage() {}, sendMessage() {} }
    },
    TextEncoder,
    setTimeout,
    clearTimeout,
    console: { error() {} }
  };
  const expectedKeys = Object.getOwnPropertyNames(initialGlobals).sort();
  vm.runInNewContext(code, initialGlobals);
  assert.deepEqual(Object.getOwnPropertyNames(initialGlobals).sort(), expectedKeys);
  assert.equal(initialGlobals.sameRecord, undefined);
  assert.equal(initialGlobals.TRANSLATION_LIMITS, undefined);
  assert.equal(initialGlobals.translationValidation, undefined);
  assert.equal(initialGlobals.rtlMetadata, undefined);
  assert.equal(initialGlobals.createDirection, undefined);
  assert.equal(initialGlobals.createLayoutMirror, undefined);
  assert.equal(initialGlobals.createRecovery, undefined);
  assert.equal(initialGlobals.PluginError, undefined);
  assert.equal(initialGlobals.recoveryJournal, undefined);

  // Strict mode turns non-writable property assignments into thrown TypeErrors rather than silent no-ops.
  const frozenLayer = { id: fixtureId('frozen'), name: 'i18n.login.title' };
  Object.defineProperty(frozenLayer, 'characters', {
    value: 'Original',
    writable: false,
    enumerable: true
  });
  const app = runtime([page(frozenLayer)]);
  const result = app.apply();
  assert.equal(result.changed, 0);
  assert.equal(result.failed, 1);
  assert.equal(frozenLayer.characters, 'Original');
  assert.deepEqual(app.errors, [['Cannot update a text layer.']]);
});

test('adapter reuses a single TextEncoder across saved-import and apply validations', () => {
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
  const storage = new Map();
  const app = runtime([page(text('i18n.login.title', 'Hello'))], {
    TextEncoder: CountingTextEncoder,
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    }
  });
  assert.equal(encoderCreations, 1);

  const record = { version: 2, name: 'strings.json', language: 'ES', translations: { ES: { 'login.title': 'Hola' } } };
  app.send({ type: 'saved-import-request', requestId: 1, action: 'save', fileId: 'file-a', record });
  assert.equal(app.messages.at(-1).ok, true);

  app.send({ type: 'saved-import-request', requestId: 2, action: 'load', protocolVersion: 1, fileId: 'file-a' });
  assert.equal(app.messages.at(-1).ok, true);
  assert.deepEqual(app.messages.at(-1).record, record);

  const applyResult = app.apply({ requestId: 3 });
  assert.equal(applyResult.ok, true);
  assert.equal(applyResult.changed, 1);

  assert.equal(encoderCreations, 1, 'adapter should construct TextEncoder only once');
  assert.ok(encodeCalls >= 5, `expected reused TextEncoder across validations, saw ${encodeCalls} encode calls`);
});

test('restoreAvailable is scope-filtered for session text recovery and preserves deleted-page visibility in file scope', async () => {
  const layerA = text('i18n.login.title', 'Original A');
  const layerB = text('i18n.login.title', 'Original B');
  const layerC = text('i18n.login.title', 'Original C');
  const pageA = page(layerA);
  const pageB = page(layerB);
  const pageC = page(layerC);
  const currentFile = { id: 'file-a', pages: [pageA, pageB, pageC] };
  const app = runtime([pageA, pageB, pageC], { currentFile });

  const applied = await app.apply({
    scope: 'file',
    language: 'ES',
    translations: { ES: { 'login.title': 'Hola' } }
  });
  assert.equal(applied.changed, 3);
  assert.equal(applied.restoreAvailable, true);

  // Restore pageA in page scope: pageA is clean while pageB/pageC still have session text recovery.
  const restoredA = app.restore({ requestId: 2, scope: 'page' });
  assert.equal(restoredA.restored, 1);
  assert.equal(restoredA.restoreAvailable, false, 'page scope disables restore once current page has no entries');
  assert.equal(layerA.characters, 'Original A');
  assert.equal(layerB.characters, 'Hola');

  app.send({ type: 'recovery-status-request', requestId: 3, fileId: 'file-a', scope: 'page' });
  assert.equal(app.messages.at(-1).restoreAvailable, false);

  app.send({ type: 'recovery-status-request', requestId: 4, fileId: 'file-a', scope: 'file' });
  assert.equal(app.messages.at(-1).restoreAvailable, true, 'file scope still reports recovery on other pages');

  // Switch active page to pageB: page scope enables restore again.
  app.penpot.currentPage = pageB;
  app.send({ type: 'recovery-status-request', requestId: 5, fileId: 'file-a', scope: 'page' });
  assert.equal(app.messages.at(-1).restoreAvailable, true);

  // Restore pageB and pageC, then delete pageC before restoring pageC so only a deleted page remains in journal.
  const restoredB = app.restore({ requestId: 6, scope: 'page' });
  assert.equal(restoredB.restoreAvailable, false);
  app.penpot.currentPage = pageA;
  currentFile.pages = [pageA, pageB];

  app.send({ type: 'recovery-status-request', requestId: 7, fileId: 'file-a', scope: 'page' });
  assert.equal(app.messages.at(-1).restoreAvailable, false);
  app.send({ type: 'recovery-status-request', requestId: 8, fileId: 'file-a', scope: 'file' });
  assert.equal(app.messages.at(-1).restoreAvailable, true,
    'file scope keeps deleted-page recovery entries visible to match planRestore missingTargets');
  const restoredMissing = app.restore({ requestId: 9, scope: 'file' });
  assert.equal(restoredMissing.missingTargets, 1);
  assert.equal(restoredMissing.restoreAvailable, true);
});

test('component copies mirror outer flex placement and translate while main components stay unmodified across Apply, direction switch, and inference', () => {
  const rootShape = { id: 'root' };
  const copyInnerChild = withPluginData({ id: 'copy-inner', x: 14, width: 20,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => true,
    isComponentCopyInstance: () => true, isComponentMainInstance: () => false });
  const copyButton = withPluginData({ id: 'copy-btn', x: 10, width: 80,
    constraintsHorizontal: 'left',
    flex: { dir: 'row', alignItems: 'center', leftPadding: 4, rightPadding: 12 },
    layoutChild: { absolute: false, marginType: 'multiple', leftMargin: 6, rightMargin: 18, alignSelf: 'start' },
    children: [copyInnerChild],
    isComponentInstance: () => true, isComponentCopyInstance: () => true, isComponentMainInstance: () => false });
  copyInnerChild.parent = copyButton;

  const mainInnerChild = withPluginData({ id: 'main-inner', x: 14, width: 20,
    constraintsHorizontal: 'left', children: [], isComponentInstance: () => true,
    isComponentMainInstance: () => true });
  const mainButton = withPluginData({ id: 'main-btn', x: 10, width: 80,
    constraintsHorizontal: 'left',
    flex: { dir: 'row', alignItems: 'center', leftPadding: 4, rightPadding: 12 },
    layoutChild: { absolute: false, marginType: 'multiple', leftMargin: 6, rightMargin: 18, alignSelf: 'start' },
    children: [mainInnerChild],
    isComponentInstance: () => true, isComponentMainInstance: () => true });
  mainInnerChild.parent = mainButton;

  const columnBoard = withPluginData({ id: 'col-board', x: 0, width: 300, parent: rootShape,
    flex: { dir: 'column', alignItems: 'start', leftPadding: 8, rightPadding: 16 },
    children: [copyButton, mainButton],
    isComponentInstance: () => false, isComponentMainInstance: () => false });
  copyButton.parent = columnBoard;
  mainButton.parent = columnBoard;

  const copyText = rtlText('i18n.btn.ok', 'OK');
  copyText.isComponentInstance = () => true;
  copyText.isComponentCopyInstance = () => true;
  copyText.isComponentMainInstance = () => false;

  const mainTaggedText = rtlText('i18n.btn.ok', 'Master OK');
  mainTaggedText.isComponentInstance = () => true;
  mainTaggedText.isComponentMainInstance = () => true;

  const mainUntaggedText = rtlText('Master Label', 'Master Label');
  mainUntaggedText.isComponentInstance = () => true;
  mainUntaggedText.isComponentMainInstance = () => true;

  const shapes = [
    columnBoard, copyButton, copyInnerChild, mainButton, mainInnerChild,
    copyText, mainTaggedText, mainUntaggedText
  ];
  const screenPage = {
    id: 'component-page', root: rootShape,
    findShapes(criteria) {
      if (!criteria) return shapes;
      if (criteria.type === 'text') return [copyText, mainTaggedText, mainUntaggedText];
      if (criteria.type === 'board') return [columnBoard, copyButton, mainButton];
      return [];
    },
    getShapeById(id) { return shapes.find(shape => shape.id === id) || null; }
  };

  const app = runtime([screenPage]);

  // Apply Arabic: copy text translates + styles RTL; main component tagged text is skipped cleanly.
  const applied = app.apply({
    requestId: 1,
    language: 'AR',
    translations: { AR: { 'btn.ok': 'موافق' } }
  });
  assert.equal(applied.tagged, 2);
  assert.equal(applied.changed, 1);
  assert.equal(applied.mainComponentSkipped, 1);
  assert.equal(applied.styled, 1);
  assert.equal(copyText.characters, 'موافق');
  assert.equal(copyText.direction, 'rtl');
  assert.equal(copyText.align, 'right');
  assert.equal(mainTaggedText.characters, 'Master OK');
  assert.equal(mainTaggedText.direction, 'ltr');
  assert.equal(mainTaggedText.align, 'left');
  assert.equal(mainTaggedText.getPluginData('localization.rtl.v1'), '');
  assert.equal(mainUntaggedText.characters, 'Master Label');

  // Switch to RTL: copy outer margins/alignSelf mirror, copy internals stay LTR, main component untouched.
  const rtl = app.switchDirection('rtl', { requestId: 2 });
  assert.equal(rtl.mainComponentSkipped, 2, 'both tagged and untagged text inside main components are skipped');
  assert.equal(rtl.layoutSubtreesSkipped, 2, 'copy internal subtree + main component are reported');
  assert.equal(copyButton.layoutChild.leftMargin, 18);
  assert.equal(copyButton.layoutChild.rightMargin, 6);
  assert.equal(copyButton.layoutChild.alignSelf, 'end');
  assert.equal(copyButton.flex.dir, 'row', 'copy internal flex stays untouched');
  assert.equal(copyButton.flex.leftPadding, 4);
  assert.equal(copyInnerChild.x, 14);
  assert.equal(mainButton.layoutChild.leftMargin, 6, 'main component outer margins stay untouched');
  assert.equal(mainButton.layoutChild.rightMargin, 18);
  assert.equal(mainButton.layoutChild.alignSelf, 'start');
  assert.equal(mainButton.getPluginData('localization.rtl.v1'), '');
  assert.equal(mainTaggedText.direction, 'ltr');
  assert.equal(mainUntaggedText.direction, 'ltr');

  // Restore reverts copy outer layout and text while keeping main component untouched.
  const restored = app.restore({ requestId: 3 });
  assert.equal(restored.restored, 1);
  assert.equal(copyText.characters, 'OK');
  assert.equal(copyText.direction, 'ltr');
  assert.equal(copyButton.layoutChild.leftMargin, 6);
  assert.equal(copyButton.layoutChild.rightMargin, 18);
  assert.equal(copyButton.layoutChild.alignSelf, 'start');
  assert.equal(mainTaggedText.characters, 'Master OK');
  assert.equal(mainButton.layoutChild.leftMargin, 6);

  // Direction inference ignores main component text layers so an LTR master on an RTL page doesn't report mixed.
  copyText.direction = 'rtl';
  app.send({ type: 'recovery-status-request', requestId: 4, fileId: 'file-a', scope: 'page' });
  assert.equal(app.messages.at(-1).direction, 'rtl');
});

test('throwing isComponentMainInstance is isolated per text layer without blocking other layers', () => {
  const broken = rtlText('i18n.login.title', 'Broken');
  broken.isComponentMainInstance = () => { throw new Error('Host component error'); };
  const good = rtlText('i18n.login.title', 'Good');
  const testPage = page(broken, good);
  const app = runtime([testPage]);

  const applied = app.apply({ requestId: 1 });
  assert.equal(applied.changed, 1);
  assert.equal(applied.failed, 1);
  assert.equal(good.characters, 'Hola');
  assert.equal(broken.characters, 'Broken');

  const rtl = app.switchDirection('rtl', { requestId: 2 });
  assert.equal(rtl.styled, 1);
  assert.equal(rtl.styleFailed, 1);
  assert.equal(good.direction, 'rtl');
  assert.equal(broken.direction, 'ltr');
});

test('adapter runs without TextEncoder (SES Compartment fallback) and matches exact UTF-8 byte lengths', () => {
  // 1. Verify the pure-JS UTF-8 byte-length helper matches TextEncoder across all UTF-16 ranges and lone surrogates.
  const validationCode = readFileSync(path.join(__dirname, '..', 'src', 'translation-validation.js'), 'utf8');
  const fallbackValidation = vm.runInNewContext(
    `${validationCode}\ncreateTranslationValidation(Error);`,
    { TextEncoder: undefined }
  );
  const nativeEncoder = new TextEncoder();
  const samples = [
    '',
    'hello world',
    '\u0000\u007f',
    '\u0080\u07fféПриветمرحبا',
    '\u0800\ud7ff\ue000\uffff語✓\ufeff',
    '😀🚀𐐷👨‍👩‍👧‍👦',
    '\ud83d',
    '\ude00',
    '\ud83da',
    'a\udc00b',
    '\ud83d\ud83d\ude00',
    '\ude00\ud83d'
  ];
  for (const sample of samples) {
    assert.equal(
      fallbackValidation.utf8ByteLength(sample),
      nativeEncoder.encode(sample).length,
      `UTF-8 byte length mismatch for ${JSON.stringify(sample)}`
    );
  }

  // 2. Adapter starts, registers onMessage, enforces the 1 MiB byte boundary, saves/loads, and applies without TextEncoder.
  for (const encoderOverride of [undefined, function ThrowingTextEncoder() { throw new Error('SES blocked'); }]) {
    const { localStorage } = createMockStorage();
    const layer = text('i18n.login.title', 'Original');
    const app = runtime([page(layer)], { TextEncoder: encoderOverride, localStorage });
    assert.equal(typeof app.send, 'function', 'onMessage must bind even when TextEncoder is unavailable');

    // Startup load succeeds and reports protocolVersion.
    app.send({ type: 'saved-import-request', requestId: 1, action: 'load', protocolVersion: 1 });
    assert.equal(app.messages.at(-1).ok, true);
    assert.equal(app.messages.at(-1).protocolVersion, 1);

    // Exact 1 MiB boundary with multi-byte UTF-8 (3-byte CJK + 4-byte emoji) is accepted; +1 byte is rejected.
    const emojiBlock = '😀'.repeat(5000); // 10,000 UTF-16 code units, 20,000 UTF-8 bytes
    const entries = {};
    for (let i = 0; i < 52; i++) entries[`e${i}`] = emojiBlock;
    const baseDict = { EN: { ...entries, tail: '' } };
    const remaining = 1024 * 1024 - nativeEncoder.encode(JSON.stringify(baseDict)).length;
    const exactDict = { EN: { ...entries, tail: 'x'.repeat(remaining) } };
    const overDict = { EN: { ...entries, tail: 'x'.repeat(remaining + 1) } };
    assert.equal(nativeEncoder.encode(JSON.stringify(exactDict)).length, 1024 * 1024);
    assert.equal(nativeEncoder.encode(JSON.stringify(overDict)).length, 1024 * 1024 + 1);

    const exactRecord = { version: 2, name: 'exact.json', language: 'EN', translations: exactDict };
    app.send({ type: 'saved-import-request', requestId: 2, action: 'save', fileId: 'file-a', record: exactRecord });
    assert.equal(app.messages.at(-1).ok, true);

    const overRecord = { version: 2, name: 'over.json', language: 'EN', translations: overDict };
    app.send({ type: 'saved-import-request', requestId: 3, action: 'save', fileId: 'file-a', record: overRecord });
    assert.equal(app.messages.at(-1).ok, false);

    const applied = app.apply({ requestId: 4, language: 'ZH', translations: { ZH: { 'login.title': '你好 😀' } } });
    assert.equal(applied.ok, true);
    assert.equal(applied.changed, 1);
    assert.equal(layer.characters, '你好 😀');
  }
});

test('startup handshake rejects missing or mismatched protocolVersion and blocks all subsequent writes', () => {
  const { storage, localStorage } = createMockStorage([
    ['localization.saved-import.v1:file-a', JSON.stringify({
      version: 2, name: 'saved.json', language: 'ES', translations: { ES: { 'login.title': 'Hola' } }, lastUsedAt: 1
    })]
  ]);
  for (const badVersion of [undefined, null, 0, 2, '1']) {
    let storageReads = 0;
    const guardedStorage = {
      ...localStorage,
      getItem(key) { storageReads++; return localStorage.getItem(key); },
      setItem() { throw new Error('must not write storage on mismatch'); },
      removeItem() { throw new Error('must not remove storage on mismatch'); }
    };
    const layer = rtlText('i18n.login.title', 'Original');
    const app = runtime([page(layer)], { localStorage: guardedStorage });

    const loadMessage = { type: 'saved-import-request', requestId: 1, action: 'load' };
    if (badVersion !== undefined) loadMessage.protocolVersion = badVersion;
    app.send(loadMessage);

    const loadReply = app.messages.at(-1);
    assert.equal(loadReply.type, 'saved-import-result');
    assert.equal(loadReply.requestId, 1);
    assert.equal(loadReply.action, 'load');
    assert.equal(loadReply.ok, false);
    assert.equal(loadReply.protocolVersion, 1);
    assert.equal(loadReply.fileId, undefined, 'mismatched handshake must omit fileId so older UIs cannot proceed');
    assert.match(loadReply.error, /versions do not match/i);
    assert.equal(storageReads, 0);

    // Every follow-up operation on this mismatched session is rejected without touching storage or design.
    app.send({ type: 'saved-import-request', requestId: 2, action: 'save', fileId: 'file-a', record: savedImport() });
    assert.equal(app.messages.at(-1).ok, false);
    assert.match(app.messages.at(-1).error, /versions do not match/i);

    app.send({ type: 'design-context-request', requestId: 3 });
    assert.equal(app.messages.at(-1).ok, false);
    assert.match(app.messages.at(-1).error, /versions do not match/i);

    app.send({ type: 'recovery-status-request', requestId: 4, fileId: 'file-a', scope: 'page' });
    assert.equal(app.messages.at(-1).ok, false);
    assert.match(app.messages.at(-1).error, /versions do not match/i);

    const applyReply = app.apply({ requestId: 5 });
    assert.equal(applyReply.ok, false);
    assert.match(applyReply.error, /versions do not match/i);

    const dirReply = app.switchDirection('rtl', { requestId: 6 });
    assert.equal(dirReply.ok, false);
    assert.match(dirReply.error, /versions do not match/i);

    const restoreReply = app.restore({ requestId: 7 });
    assert.equal(restoreReply.ok, false);
    assert.match(restoreReply.error, /versions do not match/i);

    // Context change events are also suppressed after a rejected handshake.
    const countBeforeEvents = app.messages.length;
    app.penpotEvents.pagechange?.();
    assert.equal(app.messages.length, countBeforeEvents);

    assert.equal(layer.characters, 'Original');
    assert.equal(layer.direction, 'ltr');
    assert.equal(app.history.length, 0);
    assert.equal(storage.size, 1);
  }

  // Even without a prior load handshake, an explicit mismatched protocolVersion on a mutation is rejected.
  const directLayer = text('i18n.login.title', 'Original');
  const directApp = runtime([page(directLayer)]);
  const directReply = directApp.apply({ requestId: 1, protocolVersion: 99 });
  assert.equal(directReply.ok, false);
  assert.match(directReply.error, /versions do not match/i);
  assert.equal(directLayer.characters, 'Original');
  assert.equal(directApp.history.length, 0);

  // Valid protocolVersion with no open file still reports protocolVersion alongside the missing-file error.
  const noFileApp = runtime([page()], { currentFile: null });
  noFileApp.send({ type: 'saved-import-request', requestId: 1, action: 'load', protocolVersion: 1 });
  assert.equal(noFileApp.messages.at(-1).ok, false);
  assert.equal(noFileApp.messages.at(-1).protocolVersion, 1);
  assert.match(noFileApp.messages.at(-1).error, /Open the intended design file/);
});

test('missing key payload is capped to 20 sorted entries with 40-codepoint truncation and accurate missingTotal', () => {
  const longAscii = `a_${'x'.repeat(80)}`;
  const longEmoji = `b_${'😀'.repeat(45)}`;
  const exact40 = `c_${'y'.repeat(38)}`;
  const shortKeys = Array.from({ length: 22 }, (_, index) => `k${String(index + 1).padStart(2, '0')}`);
  // Include duplicates of long keys to confirm deduplication happens before capping/counting.
  const allKeys = [longAscii, longAscii, longEmoji, exact40, ...shortKeys];
  const layers = allKeys.map(key => text(`i18n.${key}`, 'Original'));
  const app = runtime([page(...layers)]);
  const result = app.apply({ language: 'EN', translations: { EN: {} } });

  assert.equal(result.ok, true);
  assert.equal(result.tagged, allKeys.length);
  assert.equal(result.changed, 0);
  assert.equal(result.missingTotal, 25);
  assert.equal(result.missing.length, 20);
  assert.equal(result.missing[0], `${longAscii.slice(0, 40)}…`);
  assert.equal(result.missing[1], `b_${'😀'.repeat(38)}…`);
  assert.equal(result.missing[2], exact40);
  assert.deepEqual(result.missing.slice(3), shortKeys.slice(0, 17));
  assert.ok(result.missing.every(token => !/[\uD800-\uDFFF]/.test(token.replace(/\p{Extended_Pictographic}/gu, ''))));
  assert.ok(layers.every(layer => layer.characters === 'Original'));
  assert.equal(app.history.length, 0);
});

test('collectMirroredLayout guards cyclic child links, duplicate references, and excessive nesting depth', async () => {
  // 1. Direct parent-child cycle (board -> child -> board) fails only the cyclic page with zero writes.
  {
    const rootShape = { id: 'root-cycle-1' };
    const child = withPluginData({ id: 'child-1', x: 10, width: 20, constraintsHorizontal: 'left', children: [] });
    const board = withPluginData({ id: 'board-1', x: 0, width: 100, parent: rootShape, children: [child] });
    child.parent = board;
    child.children.push(board);
    const label = rtlText('i18n.title');
    label.parent = board;
    const cyclicPage = {
      id: 'cyclic-page', root: rootShape,
      findShapes(criteria) {
        if (!criteria) return [board, child, label];
        if (criteria.type === 'text') return [label];
        if (criteria.type === 'board') return [board];
        return [];
      },
      getShapeById(id) { return [board, child, label].find(shape => shape.id === id) || null; }
    };
    const healthyLayer = rtlText('i18n.other');
    const healthyPage = page(healthyLayer);
    const app = runtime([cyclicPage, healthyPage]);
    const result = await app.switchDirection('rtl', { scope: 'file' });
    assert.equal(result.ok, true);
    assert.equal(result.failedPages, 1);
    assert.equal(result.mirrored, 0);
    assert.equal(result.styled, 1);
    assert.equal(child.x, 10, 'cyclic page shapes must remain untouched');
    assert.equal(label.direction, 'ltr', 'cyclic page text must remain untouched');
    assert.equal(healthyLayer.direction, 'rtl', 'healthy page still succeeds in file scope');
    assert.ok(app.errors.some(args => args[0] === 'Cannot inspect page layout.'));
  }

  // 2. Indirect cycle (board -> a -> b -> a) and duplicate child references fail cleanly with zero writes.
  for (const mode of ['indirect-cycle', 'duplicate-child']) {
    const rootShape = { id: `root-${mode}` };
    const a = withPluginData({ id: `a-${mode}`, x: 10, width: 20, constraintsHorizontal: 'left', children: [] });
    const b = withPluginData({ id: `b-${mode}`, x: 15, width: 10, constraintsHorizontal: 'left', children: [] });
    const board = withPluginData({
      id: `board-${mode}`, x: 0, width: 100, parent: rootShape,
      children: mode === 'indirect-cycle' ? [a] : [a, a]
    });
    a.parent = board;
    if (mode === 'indirect-cycle') {
      a.children.push(b);
      b.parent = a;
      b.children.push(a);
    }
    const shapes = mode === 'indirect-cycle' ? [board, a, b] : [board, a];
    const layoutPage = {
      id: `page-${mode}`, root: rootShape,
      findShapes(criteria) {
        if (!criteria) return shapes;
        if (criteria.type === 'text') return [];
        if (criteria.type === 'board') return [board];
        return [];
      },
      getShapeById(id) { return shapes.find(shape => shape.id === id) || null; }
    };
    const app = runtime([layoutPage]);
    const result = app.switchDirection('rtl');
    assert.equal(result.ok, true);
    assert.equal(result.failedPages, 1, `${mode} should fail the page cleanly`);
    assert.equal(result.mirrored, 0);
    assert.equal(a.x, 10);
    assert.equal(app.history.length, 0);
  }

  // 3. Deeply nested chain (> 128 levels) and ID-less self-cycle are stopped by depth cap with zero writes.
  {
    const rootShape = { id: 'root-deep' };
    const nodes = [];
    let parent = rootShape;
    for (let depth = 0; depth <= 132; depth += 1) {
      const node = withPluginData({
        id: `deep-${depth}`, x: 10, width: 100, parent,
        constraintsHorizontal: 'left', children: []
      });
      if (depth > 0) parent.children.push(node);
      nodes.push(node);
      parent = node;
    }
    const deepPage = {
      id: 'deep-page', root: rootShape,
      findShapes(criteria) {
        if (!criteria) return nodes;
        if (criteria.type === 'text') return [];
        if (criteria.type === 'board') return [nodes[0]];
        return [];
      },
      getShapeById(id) { return nodes.find(shape => shape.id === id) || null; }
    };
    const app = runtime([deepPage]);
    const result = app.switchDirection('rtl');
    assert.equal(result.ok, true);
    assert.equal(result.failedPages, 1);
    assert.equal(result.mirrored, 0);
    assert.equal(app.history.length, 0);
  }

  {
    const rootShape = { id: 'root-idless' };
    const idless = withPluginData({ id: '', x: 10, width: 20, constraintsHorizontal: 'left', children: [] });
    const board = withPluginData({ id: 'board-idless', x: 0, width: 100, parent: rootShape, children: [idless] });
    idless.parent = board;
    idless.children.push(idless);
    const idlessPage = {
      id: 'idless-page', root: rootShape,
      findShapes(criteria) {
        if (!criteria) return [board, idless];
        if (criteria.type === 'text') return [];
        if (criteria.type === 'board') return [board];
        return [];
      },
      getShapeById(id) { return [board, idless].find(shape => shape.id === id) || null; }
    };
    const app = runtime([idlessPage]);
    const result = app.switchDirection('rtl');
    assert.equal(result.ok, true);
    assert.equal(result.failedPages, 1);
    assert.equal(result.mirrored, 0);
    assert.equal(app.history.length, 0);
  }
});

test('openMutationPage post-timeout rejection causes no unhandledRejection while early rejections still fail the page', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const timers = createFakeTimers();
    const first = rtlText(), second = rtlText();
    const pages = [page(first), page(second)];
    let rejectLateNavigation;
    const app = runtime(pages, {
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      openPage() {
        return new Promise((resolve, reject) => { rejectLateNavigation = reject; });
      }
    });

    const pending = app.switchDirection('rtl', { scope: 'file' });
    assert.equal(typeof rejectLateNavigation, 'function');
    // Trigger the 10-second openMutationPage timeout.
    timers.advance(10000);
    const result = await pending;
    assert.equal(result.ok, true);
    assert.equal(result.failedPages, 1);
    assert.equal(result.styled, 1);
    assert.equal(first.direction, 'rtl');
    assert.equal(second.direction, 'ltr');

    // Late rejection after the timeout settled must not trigger unhandledRejection.
    rejectLateNavigation(new Error('late host navigation failure'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(unhandled.length, 0);

    // Pre-timeout rejection must still be caught and recorded as a failed page.
    const third = rtlText(), fourth = rtlText();
    const pages2 = [page(third), page(fourth)];
    const app2 = runtime(pages2, {
      openPage() { return Promise.reject(new Error('immediate navigation failure')); }
    });
    const earlyResult = await app2.switchDirection('rtl', { scope: 'file' });
    assert.equal(earlyResult.ok, true);
    assert.equal(earlyResult.failedPages, 1);
    assert.equal(earlyResult.styled, 1);
    assert.equal(fourth.direction, 'ltr');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('emitContextChanged catches teardown penpot.ui.sendMessage failures across debounce, microtask, and cooldown timers', async () => {
  const timers = createFakeTimers();
  let throwOnSend = false;
  const app = runtime([page(rtlText())], {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    ui: {
      open() {},
      onMessage() {},
      sendMessage(msg) {
        if (throwOnSend) throw new Error('UI frame closed');
        app.messages.push(JSON.parse(JSON.stringify(msg)));
      }
    }
  });

  // 1. Debounced contentsave timer firing after UI closes does not throw.
  app.penpotEvents.contentsave();
  throwOnSend = true;
  assert.doesNotThrow(() => timers.advance(250));
  assert.equal(timers.pendingCount, 0);

  // 2. Navigation microtask firing after UI closes does not reject or leave a cooldown timer.
  app.penpotEvents.pagechange();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(timers.pendingCount, 0);

  // 3. Trailing navigation cooldown timer firing after UI closes does not throw.
  throwOnSend = false;
  app.penpotEvents.pagechange();
  await Promise.resolve();
  assert.equal(app.messages.filter(m => m.type === 'design-context-changed').length, 1);
  app.penpotEvents.pagechange();
  throwOnSend = true;
  assert.doesNotThrow(() => timers.advance(100));
  assert.equal(timers.pendingCount, 0);
});

test('recovery-status-request is rejected while a multi-page mutation is pending and succeeds once complete', async () => {
  const first = rtlText(), second = rtlText();
  const pages = [page(first), page(second)];
  let page2FindCallsDuringPending = 0;
  let scanningBlocked = false;
  const origFind2 = pages[1].findShapes.bind(pages[1]);
  pages[1].findShapes = criteria => {
    if (scanningBlocked) page2FindCallsDuringPending += 1;
    return origFind2(criteria);
  };
  let finishNavigation;
  const app = runtime(pages, {
    openPage(id) {
      return new Promise(resolve => {
        finishNavigation = () => {
          app.penpot.currentPage = pages.find(candidate => candidate.id === id);
          resolve();
        };
      });
    }
  });

  const pending = app.switchDirection('rtl', { scope: 'file' });
  scanningBlocked = true;
  for (const [requestId, scope] of [[41, 'page'], [42, 'file']]) {
    app.send({ type: 'recovery-status-request', requestId, fileId: 'file-a', scope });
    const reply = app.messages.at(-1);
    assert.deepEqual(reply, {
      type: 'recovery-status-result',
      requestId,
      ok: false,
      error: 'Another design update is in progress.'
    });
  }
  assert.equal(page2FindCallsDuringPending, 0, 'rejected recovery scans must not inspect pages');

  scanningBlocked = false;
  finishNavigation();
  // Wait for second openPage (return to original page) and complete it.
  await new Promise(resolve => setImmediate(resolve));
  finishNavigation();
  await pending;
  const switched = app.messages.find(message => message.type === 'direction-result');
  assert.equal(switched.ok, true);
  assert.equal(switched.styled, 2);

  // After mutationPending clears, recovery-status-request succeeds normally.
  app.send({ type: 'recovery-status-request', requestId: 43, fileId: 'file-a', scope: 'file' });
  const afterReply = app.messages.at(-1);
  assert.equal(afterReply.type, 'recovery-status-result');
  assert.equal(afterReply.requestId, 43);
  assert.equal(afterReply.ok, true);
  assert.equal(afterReply.direction, 'rtl');
  assert.equal(afterReply.layoutStateComplete, true);
  assert.equal(afterReply.restoreAvailable, true);
});

test('adapter passes valid penpot.theme on open and load, and forwards validated themechange events', async () => {
  // 1. Valid light/dark themes append ?theme= on penpot.ui.open and appear on saved-import load.
  for (const theme of ['dark', 'light']) {
    const storage = new Map();
    const app = runtime([page()], {
      theme,
      localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
        getKeys: () => Array.from(storage.keys())
      }
    });
    assert.equal(app.opened[0][1], `index.html?theme=${theme}`);
    app.send({ type: 'saved-import-request', requestId: 1, action: 'load', protocolVersion: 1 });
    const loadReply = app.messages.at(-1);
    assert.equal(loadReply.ok, true);
    assert.equal(loadReply.theme, theme);
  }

  // 2. Absent, invalid, or throwing penpot.theme falls back cleanly to index.html and omits theme.
  for (const overrides of [
    {},
    { theme: 'system' },
    { theme: 42 },
    {
      setupPenpot(penpot) {
        Object.defineProperty(penpot, 'theme', {
          enumerable: true,
          get() { throw new Error('theme unavailable'); }
        });
      }
    }
  ]) {
    const storage = new Map();
    const app = runtime([page()], {
      ...overrides,
      localStorage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
        getKeys: () => Array.from(storage.keys())
      }
    });
    assert.equal(app.opened[0][1], 'index.html');
    app.send({ type: 'saved-import-request', requestId: 1, action: 'load', protocolVersion: 1 });
    const loadReply = app.messages.at(-1);
    assert.equal(loadReply.ok, true);
    assert.equal('theme' in loadReply, false);
  }

  // 3. themechange forwards valid values, ignores invalid ones, and works during pending mutations.
  let finishNavigation;
  const pages = [page(rtlText()), page(rtlText())];
  const app = runtime(pages, {
    theme: 'dark',
    openPage(id) {
      return new Promise(resolve => {
        finishNavigation = () => {
          app.penpot.currentPage = pages.find(candidate => candidate.id === id);
          resolve();
        };
      });
    }
  });
  assert.equal(typeof app.penpotEvents.themechange, 'function');
  const pending = app.switchDirection('rtl', { scope: 'file' });
  app.penpotEvents.themechange('light');
  app.penpotEvents.themechange('system');
  app.penpotEvents.themechange(null);
  app.penpotEvents.themechange(123);
  app.penpotEvents.themechange('dark');
  assert.deepEqual(
    app.messages.filter(message => message.type === 'theme-changed'),
    [
      { type: 'theme-changed', theme: 'light' },
      { type: 'theme-changed', theme: 'dark' }
    ]
  );
  finishNavigation();
  await new Promise(resolve => setImmediate(resolve));
  finishNavigation();
  await pending;

  // 4. Protocol mismatch suppresses theme on load reply and subsequent themechange emissions.
  const mismatchApp = runtime([page()], { theme: 'dark' });
  mismatchApp.send({ type: 'saved-import-request', requestId: 1, action: 'load', protocolVersion: 999 });
  assert.equal(mismatchApp.messages.at(-1).ok, false);
  assert.equal('theme' in mismatchApp.messages.at(-1), false);
  const countBefore = mismatchApp.messages.length;
  mismatchApp.penpotEvents.themechange('light');
  assert.equal(mismatchApp.messages.length, countBefore);

  // 5. Teardown sendMessage error during themechange is caught without throwing.
  let throwOnSend = false;
  const teardownApp = runtime([page()], {
    theme: 'dark',
    ui: {
      open() {},
      onMessage() {},
      sendMessage() {
        if (throwOnSend) throw new Error('UI frame closed');
      }
    }
  });
  throwOnSend = true;
  assert.doesNotThrow(() => teardownApp.penpotEvents.themechange('light'));
});
