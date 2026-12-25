/*
 * Penpot-side plugin entry point.
 * Only this script accesses the global Penpot host API.
 * Text layers to localize must be named i18n.<translation-key>.
 */

function isValidTheme(value) {
  return value === "light" || value === "dark";
}

function readPenpotTheme() {
  try {
    return isValidTheme(penpot.theme) ? penpot.theme : null;
  } catch (error) {
    return null;
  }
}

const initialTheme = readPenpotTheme();
penpot.ui.open(
  "Penpot Localization",
  initialTheme ? `index.html?theme=${initialTheme}` : "index.html",
  { width: 360, height: 700 }
);

// Keep aligned with plugin/ui.js. Bump whenever UI <-> adapter messages change incompatibly.
const PROTOCOL_VERSION = 1;
const PROTOCOL_MISMATCH_ERROR =
  "Plugin UI and adapter versions do not match. Reopen the plugin or refresh Penpot.";
const STORAGE_PREFIX = "localization.saved-import.v1:";
const MIXED_TEXT_STYLE_PROPERTIES = [
  "fontId",
  "fontFamily",
  "fontVariantId",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "textTransform",
  "textDecoration",
  "direction",
  "align",
  "fills"
];
const CONTENT_SAVE_DEBOUNCE_MS = 250;
const NAVIGATION_COALESCE_MS = 100;
// Keep aligned with MAX_DISPLAYED_MISSING_KEYS and MAX_ERROR_TOKEN_LENGTH in plugin/ui.js.
const MAX_MISSING_KEYS_PAYLOAD = 20;
const MAX_MISSING_KEY_LENGTH = 40;
// Penpot rejects assigning "" to Text.characters (Code: :characters), so empty translations write a single space.
const EMPTY_TEXT_FALLBACK = " ";

class PluginError extends Error {
  constructor(message) {
    super(message);
    this.name = "PluginError";
  }
}

function truncateDiagnosticKey(key) {
  if (key.length <= MAX_MISSING_KEY_LENGTH) return key;
  const chars = Array.from(key.slice(0, (MAX_MISSING_KEY_LENGTH + 1) * 2));
  return chars.length > MAX_MISSING_KEY_LENGTH
    ? `${chars.slice(0, MAX_MISSING_KEY_LENGTH).join("")}…`
    : key;
}

function hasMixedTextStyle(layer) {
  return MIXED_TEXT_STYLE_PROPERTIES.some(property => layer[property] === "mixed");
}

function isValidId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 200;
}

function isComponentMainInstance(shape) {
  return Boolean(shape && typeof shape.isComponentMainInstance === "function"
    && shape.isComponentMainInstance());
}

function allPageShapes(page) {
  const shapes = page.findShapes();
  if (!Array.isArray(shapes)) throw new Error("Invalid shape result.");
  return shapes;
}

function recordPageFailure(result, pageId) {
  if (result.failedPageIds.has(pageId)) return;
  result.failedPageIds.add(pageId);
  result.failedPages += 1;
}

const translationValidation = createTranslationValidation(PluginError);
const rtlMetadata = createRtlMetadata(isValidId);
const direction = createDirection({ isValidId, isComponentMainInstance, rtlMetadata, allPageShapes });
const layoutMirror = createLayoutMirror({
  isValidId, isComponentMainInstance, rtlMetadata, direction, allPageShapes, recordPageFailure
});
const recovery = createRecovery({
  rtlMetadata, direction, layoutMirror, allPageShapes,
  hasMixedTextStyle, recordPageFailure, executeMutation
});

let mutationPending = false;
let protocolRejected = false;
let navigationRefreshQueued = false;
let navigationTrailingPending = false;
let navigationCooldownTimer = null;
let contentSaveTimer = null;
let lastStorageTimestamp = 0;

function isQuotaError(error) {
  if (!error || typeof error !== "object") return false;
  if (error.name === "QuotaExceededError" || error.code === 22 || error.code === 1014) return true;
  return typeof error.message === "string" && /quota/i.test(error.message);
}

function listSavedImportKeys() {
  if (typeof penpot.localStorage.getKeys !== "function") return null;
  const keys = penpot.localStorage.getKeys();
  if (!Array.isArray(keys)) throw new Error("Invalid storage key list.");
  const matched = [];
  const seen = new Set();
  for (const key of keys) {
    if (typeof key === "string" && key.startsWith(STORAGE_PREFIX) && !seen.has(key)) {
      seen.add(key);
      matched.push(key);
    }
  }
  return matched;
}

function inspectSavedImportEntries(targetKey, keys) {
  const otherEntries = [];
  let maxTimestamp = 0;
  for (const key of keys) {
    let raw;
    try {
      raw = penpot.localStorage.getItem(key);
    } catch (error) {
      continue;
    }
    const meta = translationValidation.inspectStoredMetadata(key, raw);
    if (!meta) continue;
    if (!meta.corrupt && meta.lastUsedAt <= STORAGE_LIMITS.maxMonotonicTimestamp
        && meta.lastUsedAt > maxTimestamp) {
      maxTimestamp = meta.lastUsedAt;
    }
    if (key !== targetKey) otherEntries.push(meta);
  }
  return { otherEntries, maxTimestamp };
}

function nextStorageTimestamp(existingMax = 0) {
  const boundedMax = existingMax <= STORAGE_LIMITS.maxMonotonicTimestamp ? existingMax : 0;
  const candidate = Math.max(Date.now(), lastStorageTimestamp + 1, boundedMax + 1);
  lastStorageTimestamp = Math.min(Number.MAX_SAFE_INTEGER, candidate);
  return lastStorageTimestamp;
}

function persistSavedImport(targetKey, record) {
  const keys = listSavedImportKeys();
  const snapshot = keys ? inspectSavedImportEntries(targetKey, keys) : null;
  const timestamp = nextStorageTimestamp(snapshot ? snapshot.maxTimestamp : 0);
  const serialized = translationValidation.encodeSavedImport(record, timestamp);
  const entrySize = translationValidation.utf8ByteLength(targetKey)
    + translationValidation.utf8ByteLength(serialized);
  if (entrySize > STORAGE_LIMITS.maxTotalBytes) {
    throw new Error("Saved import exceeds storage budget.");
  }
  let remaining = [];
  if (snapshot) {
    const plan = translationValidation.planStorageEvictions(snapshot.otherEntries, entrySize);
    for (const victim of plan.evict) {
      penpot.localStorage.removeItem(victim.key);
    }
    remaining = plan.remaining;
  }
  let retryIndex = 0;
  while (true) {
    try {
      penpot.localStorage.setItem(targetKey, serialized);
      return;
    } catch (error) {
      if (!isQuotaError(error) || retryIndex >= remaining.length
          || typeof penpot.localStorage.removeItem !== "function") {
        throw error;
      }
      penpot.localStorage.removeItem(remaining[retryIndex++].key);
    }
  }
}

function refreshLoadedImport(targetKey, decoded, raw) {
  if (typeof penpot.localStorage.setItem !== "function") return;
  try {
    const keys = listSavedImportKeys();
    if (!decoded.migrated) {
      if (!keys) return;
      const snapshot = inspectSavedImportEntries(targetKey, keys);
      if (!snapshot.otherEntries.length) return;
      const currentSize = translationValidation.utf8ByteLength(targetKey)
        + translationValidation.utf8ByteLength(raw);
      const totalBytes = currentSize
        + snapshot.otherEntries.reduce((sum, entry) => sum + entry.size, 0);
      const totalCount = 1 + snapshot.otherEntries.length;
      const maxOtherTimestamp = snapshot.otherEntries.reduce(
        (max, entry) => (!entry.corrupt && entry.lastUsedAt > max ? entry.lastUsedAt : max), 0
      );
      const overBudget = totalBytes > STORAGE_LIMITS.maxTotalBytes
        || totalCount > STORAGE_LIMITS.maxSavedFiles;
      const needsTouch = decoded.lastUsedAt <= maxOtherTimestamp;
      if (!overBudget && !needsTouch) return;
    }
    persistSavedImport(targetKey, decoded.record);
  } catch (error) {
    // Best-effort v1 compaction and LRU touch must not fail a valid load.
  }
}

function hasProtocolMismatch(message, requireVersion = false) {
  if (requireVersion) return message.protocolVersion !== PROTOCOL_VERSION;
  if (protocolRejected) return true;
  return message.protocolVersion !== undefined && message.protocolVersion !== PROTOCOL_VERSION;
}

function handleSavedImport(message) {
  if (!Number.isSafeInteger(message.requestId) || message.requestId < 1
      || !["load", "save", "forget", "forget-all"].includes(message.action)) return;
  const reply = {
    type: "saved-import-result",
    requestId: message.requestId,
    action: message.action,
    ...(message.action === "load" ? { protocolVersion: PROTOCOL_VERSION } : {})
  };
  if (message.action === "load") {
    if (hasProtocolMismatch(message, true)) {
      protocolRejected = true;
      reply.ok = false;
      reply.error = PROTOCOL_MISMATCH_ERROR;
      penpot.ui.sendMessage(reply);
      return;
    }
    protocolRejected = false;
    const theme = readPenpotTheme();
    if (theme) reply.theme = theme;
  } else if (hasProtocolMismatch(message)) {
    reply.ok = false;
    reply.error = PROTOCOL_MISMATCH_ERROR;
    penpot.ui.sendMessage(reply);
    return;
  }
  try {
    const fileId = penpot.currentFile && penpot.currentFile.id;
    if (!isValidId(fileId)) throw new Error("Open a design file, then reopen the plugin.");
    reply.fileId = fileId;
    if (message.action !== "load" && message.fileId !== fileId) {
      throw new Error("Design file changed. Reopen the plugin before continuing.");
    }
    const key = STORAGE_PREFIX + fileId;
    if (message.action === "load") {
      const raw = penpot.localStorage.getItem(key);
      const decoded = translationValidation.decodeSavedImport(raw);
      reply.record = decoded ? decoded.record : null;
      if (decoded) refreshLoadedImport(key, decoded, raw);
    } else if (message.action === "save") {
      const record = translationValidation.validateSavedImport(message.record);
      persistSavedImport(key, record);
    } else if (message.action === "forget") {
      penpot.localStorage.removeItem(key);
    } else {
      const keys = listSavedImportKeys();
      if (!keys) throw new Error("Cannot enumerate saved imports.");
      const targets = new Set(keys);
      targets.add(key);
      let removeFailed = false;
      for (const savedKey of targets) {
        try {
          penpot.localStorage.removeItem(savedKey);
        } catch (error) {
          removeFailed = true;
        }
      }
      if (removeFailed) throw new Error("Cannot clear all saved imports.");
    }
    reply.ok = true;
  } catch (error) {
    reply.ok = false;
    // Storage errors can contain user data; keep responses generic.
    reply.error = reply.fileId && (message.action === "load" || message.fileId === reply.fileId)
      ? "Saved file storage is unavailable or contains invalid data."
      : "Open the intended design file and reopen the plugin.";
  }
  penpot.ui.sendMessage(reply);
}

function sendOperationError(type, message, requestId) {
  penpot.ui.sendMessage({ type, requestId, ok: false, error: message });
}

function handleDesignContext(message) {
  const reply = { type: "design-context-result", requestId: message.requestId };
  try {
    const currentFile = penpot.currentFile;
    const currentPage = penpot.currentPage;
    if (!currentFile || !currentPage || !isValidId(currentFile.id) || !isValidId(currentPage.id)) {
      throw new Error("Open a design file and a page before importing translations.");
    }
    reply.ok = true;
    reply.fileId = currentFile.id;
    reply.pageId = currentPage.id;
  } catch (error) {
    reply.ok = false;
    reply.error = "Open a design file and a page before importing translations.";
  }
  penpot.ui.sendMessage(reply);
}

function captureContext(message) {
  if (message.scope !== "page" && message.scope !== "file") {
    throw new PluginError("Unsupported scope.");
  }
  const currentPage = penpot.currentPage;
  const currentFile = penpot.currentFile;
  if (!currentPage || !currentFile) {
    throw new PluginError("Open a design file and a page before using the plugin.");
  }
  if (!isValidId(currentFile.id) || message.fileId !== currentFile.id) {
    throw new PluginError("Design file changed. Reopen the plugin before continuing.");
  }
  if (message.pageId !== undefined && !isValidId(message.pageId)) {
    throw new PluginError("Invalid page context.");
  }
  if (message.scope === "page" && message.pageId !== undefined
      && message.pageId !== currentPage.id) {
    throw new PluginError(message.type === "switch-direction"
      ? "Page changed. Review the scope and try again."
      : "Page changed while reading translations. Review the scope and apply again.");
  }
  const pages = message.scope === "file" ? currentFile.pages : [currentPage];
  if (!Array.isArray(pages) || !pages.length) throw new PluginError("No pages are available.");
  const pageIds = new Set();
  for (const page of pages) {
    if (!page || !isValidId(page.id) || pageIds.has(page.id)) {
      throw new PluginError("Invalid page context.");
    }
    pageIds.add(page.id);
  }
  return {
    fileId: currentFile.id,
    scope: message.scope,
    currentPageId: currentPage.id,
    pages: pages.map(page => ({ id: page.id, proxy: page }))
  };
}

function contextStillMatches(context) {
  const currentFile = penpot.currentFile;
  const currentPage = penpot.currentPage;
  if (!currentFile || currentFile.id !== context.fileId) return false;
  if (context.scope === "page" && (!currentPage || currentPage.id !== context.currentPageId)) {
    return false;
  }
  if (!Array.isArray(currentFile.pages)) return false;
  const currentPageIds = new Set(currentFile.pages.map(page => page && page.id));
  return context.pages.every(page => currentPageIds.has(page.id));
}

function activeContextStillMatches(context) {
  return isActivePage(context.fileId, context.currentPageId)
    && contextStillMatches(context)
    && (context.scope !== "file" || penpot.currentFile.pages.length === context.pages.length);
}

function handleRecoveryStatus(message) {
  const replyType = "recovery-status-result";
  try {
    const context = captureContext(message);
    const state = direction.inspectActiveRtlMetadata(context, true);
    penpot.ui.sendMessage({
      type: replyType,
      requestId: message.requestId,
      ok: true,
      restoreAvailable: recovery.hasRecovery(context) || state.restoreAvailable,
      layoutMirrored: state.layoutMirrored,
      layoutStateComplete: state.complete,
      direction: state.direction,
      pageId: context.currentPageId
    });
  } catch (error) {
    sendOperationError(replyType,
      error instanceof PluginError ? error.message : "Cannot inspect recovery state.",
      message.requestId);
  }
}

function planApply(context, strings, language, targetDirection = null) {
  const rtl = targetDirection ? targetDirection === "rtl" : direction.isRtlLanguage(language);
  const result = {
    pageCount: context.pages.length,
    rtl,
    tagged: 0,
    alreadyCorrect: 0,
    skipped: 0,
    mainComponentSkipped: 0,
    failed: 0,
    failedPages: 0,
    failedPageIds: new Set(),
    blockedPageIds: new Set(),
    styleConflicts: 0,
    styleMetadataConflicts: 0,
    layoutConflicts: 0,
    layoutMetadataConflicts: 0,
    layoutSkipped: 0,
    layoutUnsupported: 0,
    layoutSubtreesSkipped: 0,
    styleFailed: 0,
    styleUnsupported: 0,
    layoutFailed: 0,
    layoutFailureReasons: layoutMirror.createLayoutFailureReasons(),
    missing: new Set(),
    emptyValues: new Set(),
    operations: [],
    styleOperations: [],
    layoutOperations: [],
    pageOperations: []
  };
  for (const page of context.pages) {
    let textLayers;
    let keepPageDirection;
    let pageOperation;
    const layoutStart = result.layoutOperations.length;
    const styleStart = result.styleOperations.length;
    const failuresBefore = layoutMirror.managedIssues(result);
    try {
      textLayers = page.proxy.findShapes({ type: "text" });
      if (!Array.isArray(textLayers)) throw new Error("Invalid shape result.");
      if (targetDirection) {
        pageOperation = layoutMirror.planPageDirection(page, textLayers, targetDirection, result);
      } else {
        try {
          keepPageDirection = Boolean(direction.readPageDirection(page.proxy));
        } catch (error) {
          keepPageDirection = true;
          result.styleConflicts += 1;
          result.styleMetadataConflicts += 1;
        }
      }
    } catch (error) {
      recordPageFailure(result, page.id);
      console.error("Cannot inspect a page.");
      continue;
    }
    if (result.failedPageIds.has(page.id)) continue;
    for (const layer of textLayers) {
      if (targetDirection) {
        direction.planTextDirection(page.id, layer, targetDirection, result);
        continue;
      }
      let name;
      try {
        name = layer.name;
      } catch (error) {
        result.failed += 1;
        console.error("Cannot inspect a text layer.");
        continue;
      }
      if (typeof name !== "string" || !name.startsWith("i18n.")) continue;
      const key = name.slice("i18n.".length).trim();
      if (!key) continue;
      result.tagged += 1;
      let inMainComponent;
      try {
        inMainComponent = isComponentMainInstance(layer);
      } catch (error) {
        result.failed += 1;
        console.error("Cannot inspect a text layer.");
        continue;
      }
      if (inMainComponent) {
        result.mainComponentSkipped += 1;
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(strings, key)) {
        result.missing.add(key);
        continue;
      }
      try {
        const before = layer.characters;
        const rawAfter = strings[key];
        const isEmptyTranslation = rawAfter === "";
        const after = isEmptyTranslation ? EMPTY_TEXT_FALLBACK : rawAfter;
        const inspected = direction.inspectRtlMetadata(layer);
        const metadata = inspected.metadata;
        const managesStyle = !keepPageDirection && (rtl || Boolean(metadata && metadata.textStyle
          && metadata.textStyle.active !== "baseline"));
        if (!isValidId(layer.id)) {
          result.failed += 1;
        } else if ((before !== after || managesStyle) && hasMixedTextStyle(layer)) {
          result.skipped += 1;
        } else {
          if (isEmptyTranslation) result.emptyValues.add(key);
          if (before === after) result.alreadyCorrect += 1;
          else result.operations.push({
            fileId: context.fileId, pageId: page.id, shapeId: layer.id, before, after
          });
          if (inspected.invalid) {
            result.styleConflicts += 1;
            result.styleMetadataConflicts += 1;
          } else if (managesStyle) {
            const current = direction.textStyleValues(layer);
            if (rtl && current.direction === null) {
              result.styleUnsupported += 1;
              continue;
            }
            const planned = rtlMetadata.planTransition(metadata?.textStyle, "textStyle", current,
              direction.rtlTextStyle(current), rtl ? "rtl" : "baseline");
            if (planned.conflict) result.styleConflicts += 1;
            else if (planned.operation) result.styleOperations.push({
              pageId: page.id, shapeId: layer.id, ...planned.operation
            });
          }
        }
      } catch (error) {
        result.failed += 1;
        console.error("Cannot inspect a text layer.");
      }
    }
    if (pageOperation && (pageOperation.previous !== targetDirection
        || result.layoutOperations.length > layoutStart || result.styleOperations.length > styleStart)) {
      result.pageOperations.push(pageOperation);
    }
    if (layoutMirror.managedIssues(result) > failuresBefore) result.blockedPageIds.add(page.id);
  }
  return result;
}

function executeMutation(context, plan, execution, executePage) {
  const byPage = new Map(context.pages.map(page => [page.id, {
    ...page, operations: [], styleOperations: [], layoutOperations: [], pageOperation: null
  }]));
  for (const key of ["operations", "styleOperations", "layoutOperations"]) {
    for (const operation of plan[key]) byPage.get(operation.pageId)[key].push(operation);
  }
  for (const operation of plan.pageOperations) byPage.get(operation.pageId).pageOperation = operation;
  const pages = [...byPage.values()].filter(page => page.pageOperation || page.operations.length
    || page.styleOperations.length || page.layoutOperations.length);
  if (!pages.length) return execution;
  if (!contextStillMatches(context)) {
    plan.failed += plan.operations.length + plan.styleOperations.length
      + plan.layoutOperations.length + plan.pageOperations.length;
    return execution;
  }
  const writePage = page => {
    if (!isActivePage(context.fileId, page.id)) {
      recordPageFailure(plan, page.id);
      return;
    }
    let historyId;
    try {
      historyId = penpot.history.undoBlockBegin();
      if (typeof historyId !== "symbol") throw new Error("Cannot start design history.");
    } catch (error) {
      plan.failed += page.operations.length + page.styleOperations.length
        + page.layoutOperations.length + Number(Boolean(page.pageOperation));
      execution.historyFailed = true;
      console.error("Cannot start design history.");
      return;
    }
    try {
      executePage(page);
    } finally {
      try {
        penpot.history.undoBlockFinish(historyId);
      } catch (error) {
        execution.historyFailed = true;
        console.error("Cannot finish design history.");
      }
    }
  };
  // Penpot's undo transaction is shared with the workspace. Keep navigation outside it.
  if (pages.some(page => page.id !== context.currentPageId)) {
    return executeAcrossPages(context, pages, plan, writePage).then(() => execution);
  }
  writePage(pages[0]);
  return execution;
}

function isActivePage(fileId, pageId) {
  return penpot.currentFile?.id === fileId && penpot.currentPage?.id === pageId;
}

async function openMutationPage(pageId) {
  let timeout;
  const navigation = Promise.resolve(penpot.openPage(pageId));
  // Prevent an unhandled rejection if penpot.openPage rejects after the timeout settles.
  navigation.catch(() => {});
  try {
    await Promise.race([
      navigation,
      new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("Page navigation timed out.")), 10000);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function executeAcrossPages(context, pages, plan, executePage) {
  const originalPageId = context.currentPageId;
  let activePageId = originalPageId;
  try {
    for (const page of pages) {
      if (!isActivePage(context.fileId, activePageId)
          || !Array.isArray(penpot.currentFile.pages)
          || !penpot.currentFile.pages.some(candidate => candidate?.id === page.id)) {
        recordPageFailure(plan, page.id);
        continue;
      }
      if (page.id !== activePageId) {
        try {
          await openMutationPage(page.id);
        } catch (error) {
          recordPageFailure(plan, page.id);
          continue;
        }
        if (!isActivePage(context.fileId, page.id)) {
          recordPageFailure(plan, page.id);
          continue;
        }
        activePageId = page.id;
      }
      executePage(page);
    }
  } finally {
    if (activePageId !== originalPageId && isActivePage(context.fileId, activePageId)) {
      try {
        await openMutationPage(originalPageId);
        if (!isActivePage(context.fileId, originalPageId)) throw new Error("Page changed.");
      } catch (error) {
        recordPageFailure(plan, originalPageId);
      }
    }
  }
}

function executeApply(context, plan) {
  const execution = { changed: 0, styled: 0, mirrored: 0, conflicts: 0, historyFailed: false };
  return executeMutation(context, plan, execution, target => {
    const { proxy: page, pageOperation } = target;
    if (pageOperation) {
      try {
        if (direction.readPageDirection(page) !== pageOperation.previous) {
          throw new Error("Page direction changed.");
        }
        if (pageOperation.previous !== pageOperation.pending) {
          direction.writePageDirection(page, pageOperation.pending);
        }
      } catch (error) {
        recordPageFailure(plan, target.id);
        return;
      }
    }
    for (const operation of target.operations) {
      try {
        const layer = page.getShapeById(operation.shapeId);
        if (!layer) {
          plan.failed += 1;
          continue;
        }
        if (layer.characters !== operation.before) {
          execution.conflicts += 1;
          continue;
        }
        layer.characters = operation.after;
        let actualText;
        let readbackFailed = false;
        try {
          actualText = layer.characters;
        } catch (error) {
          actualText = operation.after;
          readbackFailed = true;
        }
        if (readbackFailed || actualText !== operation.before) {
          recovery.recordRecovery(operation, actualText);
        }
        if (!readbackFailed && actualText === operation.after) execution.changed += 1;
        else plan.failed += 1;
      } catch (error) {
        plan.failed += 1;
        console.error("Cannot update a text layer.");
      }
    }
    const issuesBefore = layoutMirror.managedIssues(plan);
    execution.styled += layoutMirror.executeManagedOperations(page, target.styleOperations, "style", plan);
    execution.mirrored += layoutMirror.executeManagedOperations(page, target.layoutOperations, "layout", plan);
    if (pageOperation && !plan.failedPageIds.has(target.id) && !plan.blockedPageIds.has(target.id)
        && issuesBefore === layoutMirror.managedIssues(plan)) {
      try {
        if (direction.readPageDirection(page) !== pageOperation.pending) {
          throw new Error("Page direction changed.");
        }
        direction.writePageDirection(page, pageOperation.direction);
      } catch (error) {
        recordPageFailure(plan, target.id);
      }
    }
  });
}

async function handleApply(message) {
  const switching = message.type === "switch-direction";
  const replyType = switching ? "direction-result" : "localization-result";
  try {
    if (switching && (!isDirection(message.direction)
        || message.scope === "page" && !isValidId(message.pageId))) {
      throw new PluginError("Invalid direction or page context.");
    }
    const strings = switching ? null
      : translationValidation.validateTranslations(message.translations, message.language);
    const context = captureContext(message);
    const plan = planApply(context, strings, message.language, switching ? message.direction : null);
    let execution = executeApply(context, plan);
    if (execution.then) execution = await execution;
    const contextMatches = activeContextStillMatches(context);
    const state = direction.inspectActiveRtlMetadata(context, contextMatches);
    const missingKeys = [...plan.missing].sort();
    const missing = missingKeys.slice(0, MAX_MISSING_KEYS_PAYLOAD).map(truncateDiagnosticKey);
    const emptyKeys = [...plan.emptyValues].sort();
    const emptyValues = emptyKeys.slice(0, MAX_MISSING_KEYS_PAYLOAD).map(truncateDiagnosticKey);
    penpot.ui.sendMessage({
      type: replyType,
      requestId: message.requestId,
      ok: true,
      ...(switching ? { direction: message.direction } : { language: message.language }),
      scopeDirection: contextMatches ? state.direction : null,
      pageId: contextMatches ? context.currentPageId : null,
      rtl: plan.rtl,
      layoutMirrored: state.layoutMirrored,
      layoutStateComplete: state.complete,
      pageCount: plan.pageCount,
      tagged: plan.tagged,
      changed: execution.changed,
      alreadyCorrect: plan.alreadyCorrect,
      skipped: plan.skipped,
      mainComponentSkipped: plan.mainComponentSkipped,
      failed: plan.failed,
      failedPages: plan.failedPages,
      conflicts: execution.conflicts,
      styled: execution.styled,
      mirrored: execution.mirrored,
      layoutSkipped: plan.layoutSkipped,
      layoutUnsupported: plan.layoutUnsupported,
      layoutSubtreesSkipped: plan.layoutSubtreesSkipped,
      styleConflicts: plan.styleConflicts,
      styleMetadataConflicts: plan.styleMetadataConflicts,
      layoutConflicts: plan.layoutConflicts,
      layoutMetadataConflicts: plan.layoutMetadataConflicts,
      styleFailed: plan.styleFailed,
      styleUnsupported: plan.styleUnsupported,
      layoutFailed: plan.layoutFailed,
      layoutFailureReasons: plan.layoutFailureReasons,
      historyFailed: execution.historyFailed,
      restoreAvailable: recovery.hasRecovery(context) || state.restoreAvailable,
      missing,
      missingTotal: missingKeys.length,
      emptyValues,
      emptyValuesTotal: emptyKeys.length
    });
  } catch (error) {
    console.error("Localization failed.");
    sendOperationError(replyType,
      error instanceof PluginError ? error.message : "Localization failed.",
      message.requestId);
  } finally {
    mutationPending = false;
  }
}

async function handleRestore(message) {
  const replyType = "restore-result";
  try {
    const context = captureContext(message);
    const plan = recovery.planRestore(context);
    let execution = recovery.executeRestore(context, plan);
    if (execution.then) execution = await execution;
    const contextMatches = activeContextStillMatches(context);
    const state = direction.inspectActiveRtlMetadata(context, contextMatches);
    penpot.ui.sendMessage({
      type: replyType,
      requestId: message.requestId,
      ok: true,
      scopeDirection: contextMatches ? state.direction : null,
      pageId: contextMatches ? context.currentPageId : null,
      pageCount: plan.pageCount,
      failedPages: plan.failedPages,
      targeted: plan.targeted,
      restored: execution.restored,
      stylesRestored: execution.stylesRestored,
      layoutsRestored: execution.layoutsRestored,
      layoutMirrored: state.layoutMirrored,
      layoutStateComplete: state.complete,
      skipped: plan.skipped,
      conflicts: plan.conflicts,
      styleConflicts: plan.styleConflicts,
      styleMetadataConflicts: plan.styleMetadataConflicts,
      layoutConflicts: plan.layoutConflicts,
      layoutMetadataConflicts: plan.layoutMetadataConflicts,
      metadataConflicts: plan.metadataConflicts,
      layoutSkipped: plan.layoutSkipped,
      layoutUnsupported: plan.layoutUnsupported,
      layoutSubtreesSkipped: plan.layoutSubtreesSkipped,
      styleFailed: plan.styleFailed,
      layoutFailed: plan.layoutFailed,
      layoutFailureReasons: plan.layoutFailureReasons,
      missingTargets: plan.missingTargets,
      failed: plan.failed,
      historyFailed: execution.historyFailed,
      restoreAvailable: plan.failedPages > 0
        || recovery.hasRecovery(context) || state.restoreAvailable
    });
  } catch (error) {
    console.error("Recovery failed.");
    sendOperationError(replyType,
      error instanceof PluginError ? error.message : "Recovery failed.",
      message.requestId);
  } finally {
    mutationPending = false;
  }
}

penpot.ui.onMessage((message) => {
  if (message && message.type === "saved-import-request") {
    handleSavedImport(message);
    return;
  }
  if (!message || !Number.isSafeInteger(message.requestId) || message.requestId < 1) return;
  if (message.type === "design-context-request") {
    if (hasProtocolMismatch(message)) {
      sendOperationError("design-context-result", PROTOCOL_MISMATCH_ERROR, message.requestId);
      return;
    }
    handleDesignContext(message);
  } else if (["apply-language", "switch-direction", "restore-localization"].includes(message.type)) {
    const restore = message.type === "restore-localization";
    const replyType = restore ? "restore-result"
      : message.type === "switch-direction" ? "direction-result" : "localization-result";
    if (hasProtocolMismatch(message)) {
      sendOperationError(replyType, PROTOCOL_MISMATCH_ERROR, message.requestId);
      return;
    }
    if (mutationPending) {
      sendOperationError(replyType, "Another design update is in progress.", message.requestId);
      return;
    }
    mutationPending = true;
    clearScheduledContextRefresh();
    return restore ? handleRestore(message) : handleApply(message);
  } else if (message.type === "recovery-status-request") {
    if (hasProtocolMismatch(message)) {
      sendOperationError("recovery-status-result", PROTOCOL_MISMATCH_ERROR, message.requestId);
      return;
    }
    if (mutationPending) {
      sendOperationError("recovery-status-result", "Another design update is in progress.", message.requestId);
      return;
    }
    handleRecoveryStatus(message);
  }
});

function clearScheduledContextRefresh() {
  navigationRefreshQueued = false;
  navigationTrailingPending = false;
  if (navigationCooldownTimer !== null) {
    clearTimeout(navigationCooldownTimer);
    navigationCooldownTimer = null;
  }
  if (contentSaveTimer !== null) {
    clearTimeout(contentSaveTimer);
    contentSaveTimer = null;
  }
}

function emitContextChanged(reason) {
  if (mutationPending || protocolRejected) return false;
  try {
    penpot.ui.sendMessage({ type: "design-context-changed", reason });
    return true;
  } catch (error) {
    return false;
  }
}

function startNavigationCooldown() {
  navigationCooldownTimer = setTimeout(() => {
    navigationCooldownTimer = null;
    if (navigationTrailingPending && !mutationPending) {
      navigationTrailingPending = false;
      if (emitContextChanged("navigation")) startNavigationCooldown();
    } else {
      navigationTrailingPending = false;
    }
  }, NAVIGATION_COALESCE_MS);
}

function scheduleContextRefresh(reason) {
  if (mutationPending) return;
  if (reason === "contentsave") {
    if (navigationRefreshQueued || navigationTrailingPending) return;
    if (contentSaveTimer !== null) clearTimeout(contentSaveTimer);
    contentSaveTimer = setTimeout(() => {
      contentSaveTimer = null;
      emitContextChanged("contentsave");
    }, CONTENT_SAVE_DEBOUNCE_MS);
    return;
  }
  if (contentSaveTimer !== null) {
    clearTimeout(contentSaveTimer);
    contentSaveTimer = null;
  }
  if (navigationCooldownTimer !== null) {
    navigationTrailingPending = true;
    return;
  }
  if (navigationRefreshQueued) return;
  navigationRefreshQueued = true;
  Promise.resolve().then(() => {
    if (!navigationRefreshQueued) return;
    navigationRefreshQueued = false;
    if (mutationPending) return;
    if (emitContextChanged("navigation")) startNavigationCooldown();
  });
}

function emitThemeChanged(theme) {
  if (protocolRejected || !isValidTheme(theme)) return false;
  try {
    penpot.ui.sendMessage({ type: "theme-changed", theme });
    return true;
  } catch (error) {
    return false;
  }
}

// The UI refreshes scope status without sending host proxies across the bridge.
if (typeof penpot.on === "function") {
  penpot.on("pagechange", () => scheduleContextRefresh("navigation"));
  penpot.on("filechange", () => scheduleContextRefresh("navigation"));
  penpot.on("contentsave", () => scheduleContextRefresh("contentsave"));
  penpot.on("themechange", (theme) => emitThemeChanged(theme));
}
