(() => {
  "use strict";

  const languageSelect = document.getElementById("language");
  const scopeSelect = document.getElementById("scope");
  const status = document.getElementById("status");
  const fileInput = document.getElementById("translation-file");
  const chooseFileButton = document.getElementById("choose-file");
  const source = document.getElementById("source");
  const rememberStatus = document.getElementById("remember-status");
  const applyButton = document.getElementById("apply");
  const restoreButton = document.getElementById("restore");
  const forgetButton = document.getElementById("forget");
  const forgetAllButton = document.getElementById("forget-all");
  const directionStatus = document.getElementById("direction-status");
  const directionChoice = document.getElementById("direction-choice");
  const directionSelect = document.getElementById("target-direction");
  const directionButton = document.getElementById("switch-direction");
  // Keep aligned with src/translation-validation.js and README.md#translation-json.
  const TRANSLATION_LIMITS = {
    maxBytes: 1024 * 1024,
    maxLanguages: 64,
    maxLanguageLength: 35,
    languageCodePattern: /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/,
    maxEntries: 10000,
    maxKeyLength: 200,
    maxValueLength: 20000,
    maxSavedNameLength: 1024
  };
  const MAX_BYTES = TRANSLATION_LIMITS.maxBytes;
  const MAX_ERROR_TOKEN_LENGTH = 40;
  // Keep aligned with MAX_MISSING_KEYS_PAYLOAD in src/plugin.js.
  const MAX_DISPLAYED_MISSING_KEYS = 20;
  // Keep aligned with src/plugin.js. Bump whenever UI <-> adapter messages change incompatibly.
  const PROTOCOL_VERSION = 1;
  const PROTOCOL_MISMATCH_ERROR =
    "Plugin UI and adapter versions do not match. Reopen the plugin or refresh Penpot.";
  const REQUEST_TIMEOUTS = {
    storage: 10000,
    context: 10000,
    recovery: 15000,
    mutation: 30000
  };
  const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
  const embedded = Boolean(window.parent && window.parent !== window);
  const textEncoder = new TextEncoder();
  const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const languageNames = {
    AF: "Afrikaans",
    AR: "Arabic",
    BG: "Bulgarian",
    BN: "Bengali",
    CA: "Catalan",
    CKB: "Central Kurdish",
    CS: "Czech",
    DA: "Danish",
    DE: "German",
    DV: "Divehi",
    EL: "Greek",
    EN: "English",
    ES: "Spanish",
    ET: "Estonian",
    FA: "Persian",
    FI: "Finnish",
    FIL: "Filipino",
    FR: "French",
    GU: "Gujarati",
    HE: "Hebrew",
    HI: "Hindi",
    HR: "Croatian",
    HU: "Hungarian",
    ID: "Indonesian",
    IS: "Icelandic",
    IT: "Italian",
    JA: "Japanese",
    KN: "Kannada",
    KO: "Korean",
    LT: "Lithuanian",
    LV: "Latvian",
    ML: "Malayalam",
    MR: "Marathi",
    MS: "Malay",
    NB: "Norwegian Bokmål",
    NE: "Nepali",
    NL: "Dutch",
    NN: "Norwegian Nynorsk",
    NO: "Norwegian",
    PA: "Punjabi",
    PL: "Polish",
    PS: "Pashto",
    PT: "Portuguese",
    RO: "Romanian",
    RU: "Russian",
    SD: "Sindhi",
    SK: "Slovak",
    SL: "Slovenian",
    SR: "Serbian",
    SV: "Swedish",
    SW: "Swahili",
    TA: "Tamil",
    TE: "Telugu",
    TH: "Thai",
    TR: "Turkish",
    UG: "Uyghur",
    UK: "Ukrainian",
    UR: "Urdu",
    VI: "Vietnamese",
    YI: "Yiddish",
    ZH: "Chinese"
  };
  let loading = false;
  let protocolMismatch = false;
  let parentOrigin = null;
  let translations = null;
  let activeImport = null;
  let fileId = null;
  let storageRequestId = 0;
  let pendingStorage = null;
  let contextRequestId = 0;
  let pendingContext = null;
  let applyRequestId = 0;
  let pendingApply = null;
  let restoreRequestId = 0;
  let pendingRestore = null;
  let recoveryRequestId = 0;
  let pendingRecovery = null;
  let queuedBackgroundRecovery = false;
  let deferredContextRefresh = false;
  let restoreAvailable = false;
  let directionContext = null;
  let restoreDirectionFocus = false;
  let failedApply = null;
  let restoreApplyFocus = false;
  let restoreRestoreFocus = false;
  const LAYOUT_FAILURE_LABELS = {
    alignment: "alignment",
    constraints: "constraints",
    flexDirection: "flex direction",
    margins: "margins",
    metadata: "recovery metadata",
    padding: "padding",
    position: "position",
    target: "shape access/readback"
  };

  function setStatus(text, tone = "normal") {
    status.textContent = text;
    status.classList.toggle("error", tone === true || tone === "error");
    status.classList.toggle("warning", tone === "warning");
  }

  function validLayoutFailureReasons(value, expectedTotal) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const expectedKeys = Object.keys(LAYOUT_FAILURE_LABELS);
    const keys = Object.keys(value);
    if (keys.length !== expectedKeys.length
        || keys.some(key => !Object.prototype.hasOwnProperty.call(LAYOUT_FAILURE_LABELS, key))) {
      return false;
    }
    const counts = expectedKeys.map(key => value[key]);
    return counts.every(count => Number.isSafeInteger(count) && count >= 0)
      && counts.reduce((sum, count) => sum + count, 0) === expectedTotal;
  }

  function formatLayoutFailureReasons(reasons) {
    return Object.keys(LAYOUT_FAILURE_LABELS)
      .filter(key => reasons[key] > 0)
      .map(key => `${LAYOUT_FAILURE_LABELS[key]}: ${reasons[key]}`)
      .join("; ");
  }

  function formatErrorToken(value) {
    const token = String(value);
    if (token.length <= MAX_ERROR_TOKEN_LENGTH) return token;
    const chars = Array.from(token.slice(0, (MAX_ERROR_TOKEN_LENGTH + 1) * 2));
    return chars.length > MAX_ERROR_TOKEN_LENGTH
      ? `${chars.slice(0, MAX_ERROR_TOKEN_LENGTH).join("")}…`
      : token;
  }

  function ensureSentencePunctuation(message) {
    const trimmed = String(message || "").trim();
    if (!trimmed) return "";
    return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  }

  function validateDictionary(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Expected a JSON object of language maps.");
    }
    const languages = Object.keys(data);
    if (!languages.length || languages.length > TRANSLATION_LIMITS.maxLanguages) {
      throw new Error("Use 1–64 languages.");
    }
    let entries = 0;
    for (const language of languages) {
      if (language.length > TRANSLATION_LIMITS.maxLanguageLength
          || !TRANSLATION_LIMITS.languageCodePattern.test(language)) {
        throw new Error(`Invalid language code: ${formatErrorToken(language)}. Use codes such as EN, de, or zh-Hans.`);
      }
      const strings = data[language];
      if (!strings || typeof strings !== "object" || Array.isArray(strings)) {
        throw new Error(`${formatErrorToken(language)} must contain a flat object of translation strings.`);
      }
      const keys = Object.keys(strings);
      entries += keys.length;
      if (entries > TRANSLATION_LIMITS.maxEntries) {
        throw new Error("Use at most 10,000 translation entries in total.");
      }
      for (const key of keys) {
        if (!key.trim() || key !== key.trim() || key.length > TRANSLATION_LIMITS.maxKeyLength) {
          throw new Error(`${formatErrorToken(language)}: keys must be nonblank, unpadded, and at most 200 characters.`);
        }
        if (typeof strings[key] !== "string" || strings[key].length > TRANSLATION_LIMITS.maxValueLength) {
          throw new Error(`${formatErrorToken(language)}.${formatErrorToken(key)} must be a string of at most 20,000 characters.`);
        }
      }
    }
    return data;
  }

  function setLoading(value) {
    loading = value;
    updateControls();
  }

  function clearPendingTimer(pending) {
    if (pending && pending.timer !== null && pending.timer !== undefined) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
  }

  function reverseDirection() {
    if (!directionContext || directionContext.incomplete) return "";
    if (directionContext.direction === "ltr") return "rtl";
    if (directionContext.direction === "rtl") return "ltr";
    return "";
  }

  function isBusy() {
    return loading || pendingContext !== null
      || pendingApply !== null || pendingRestore !== null;
  }

  function isValidDirectionValue(value) {
    return value === "ltr" || value === "rtl" || value === "mixed" || value === "unknown";
  }

  function isValidTheme(value) {
    return value === "light" || value === "dark";
  }

  function applyTheme(theme) {
    if (!isValidTheme(theme)) return false;
    const root = document.documentElement;
    if (root && root.dataset) {
      root.dataset.theme = theme;
      return true;
    }
    if (root && typeof root.setAttribute === "function") {
      root.setAttribute("data-theme", theme);
      return true;
    }
    return false;
  }

  function readInitialTheme() {
    try {
      const search = typeof window.location?.search === "string" ? window.location.search : "";
      if (!search) return null;
      const theme = new URLSearchParams(search).get("theme");
      return isValidTheme(theme) ? theme : null;
    } catch (error) {
      return null;
    }
  }

  function isValidPageId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 200;
  }

  function applyDirectionContext(scope, direction, pageId, layoutStateComplete) {
    if (scope === "page" && directionContext?.pageId !== pageId) {
      directionSelect.value = "";
    }
    directionContext = {
      direction,
      pageId,
      incomplete: !layoutStateComplete
    };
    if (reverseDirection()) directionSelect.value = "";
  }

  function canFocus(element) {
    return Boolean(element) && !element.disabled && !element.hidden
      && (element !== directionSelect || !directionChoice.hidden);
  }

  function focusFirstAvailable(candidates) {
    for (const element of candidates) {
      if (canFocus(element)) {
        element.focus();
        return true;
      }
    }
    return false;
  }

  function isValidParentOrigin(origin) {
    if (typeof origin !== "string" || !origin || origin === "null") return false;
    let parsed;
    try {
      parsed = new URL(origin);
    } catch (error) {
      return false;
    }
    if (parsed.origin !== origin) return false;
    if (parsed.protocol === "https:") return Boolean(parsed.hostname);
    if (parsed.protocol === "http:") return LOOPBACK_HOSTS.has(parsed.hostname);
    return false;
  }

  function postToParent(message, options = {}) {
    if (!embedded) throw new Error("Open this plugin inside Penpot.");
    const targetOrigin = parentOrigin || (options.allowWildcard ? "*" : null);
    if (!targetOrigin) throw new Error("Parent origin is not verified.");
    window.parent.postMessage(message, targetOrigin);
  }

  function updateControls() {
    const busy = isBusy();
    const controlsDisabled = busy || !embedded || protocolMismatch;
    const hasSelection = translations && languageSelect.value && fileId;
    const needsRetry = matchesCurrentChoice(failedApply);
    fileInput.disabled = controlsDisabled;
    chooseFileButton.disabled = controlsDisabled;
    languageSelect.disabled = controlsDisabled || !translations;
    scopeSelect.disabled = controlsDisabled;
    const currentDirection = directionContext?.direction;
    const reverse = reverseDirection();
    const target = reverse || directionSelect.value;
    const blockingRecovery = Boolean(pendingRecovery && !pendingRecovery.background);
    directionStatus.textContent = !embedded || protocolMismatch ? "Direction is unavailable."
      : blockingRecovery ? "Checking direction…"
      : directionContext?.incomplete ? "Conversion incomplete. Choose a direction to retry or reverse."
      : currentDirection === "ltr" || currentDirection === "rtl"
        ? `Direction: ${currentDirection.toUpperCase()}`
        : currentDirection === "mixed" ? "Mixed direction."
        : currentDirection === "unknown" ? "Unknown direction."
        : "Direction is unavailable.";
    directionChoice.hidden = !embedded || protocolMismatch || !directionContext || Boolean(reverse);
    directionSelect.disabled = controlsDisabled || blockingRecovery || directionChoice.hidden;
    directionButton.hidden = !embedded || protocolMismatch || !directionContext;
    directionButton.disabled = controlsDisabled || blockingRecovery || directionButton.hidden || !target;
    directionButton.textContent = target ? `Switch to ${target.toUpperCase()}` : "Switch direction";
    applyButton.disabled = controlsDisabled || !hasSelection;
    applyButton.textContent = pendingApply && !pendingApply.direction ? "Applying…" : needsRetry ? "Try again"
      : scopeSelect.value === "file" ? "Apply to all pages" : "Apply to current page";
    restoreButton.disabled = controlsDisabled || !fileId || !restoreAvailable;
    restoreButton.textContent = pendingRestore ? "Restoring…"
      : scopeSelect.value === "file" ? "Restore all pages" : "Restore current page";
    forgetButton.disabled = controlsDisabled || !fileId;
    forgetAllButton.disabled = controlsDisabled || !fileId;
    if (!busy && !blockingRecovery && restoreDirectionFocus) {
      restoreDirectionFocus = false;
      focusFirstAvailable([directionButton, directionSelect, applyButton, scopeSelect, chooseFileButton]);
    }
    if (!busy && restoreApplyFocus) {
      restoreApplyFocus = false;
      focusFirstAvailable([applyButton, directionButton, directionSelect, scopeSelect, chooseFileButton]);
    }
    if (!busy && restoreRestoreFocus) {
      restoreRestoreFocus = false;
      focusFirstAvailable([restoreButton, applyButton, directionButton, directionSelect, scopeSelect, chooseFileButton]);
    }
  }

  function matchesCurrentChoice(choice) {
    return choice !== null && choice.language === languageSelect.value
      && choice.scope === scopeSelect.value && choice.translations === translations;
  }

  function parseDictionary(text) {
    if (typeof text !== "string") throw new Error("Invalid saved file.");
    if (text.length > MAX_BYTES || textEncoder.encode(text).length > MAX_BYTES) {
      throw new Error("Translation JSON exceeds the 1 MiB limit.");
    }
    return validateDictionary(JSON.parse(text.replace(/^\uFEFF/, "")));
  }

  function createLanguagePlaceholder() {
    const option = new Option("Choose a language", "");
    option.disabled = true;
    return option;
  }

  function useDictionary(data, name, language = "") {
    if (typeof name !== "string" || !name.length || name.length > TRANSLATION_LIMITS.maxSavedNameLength) {
      throw new Error("Invalid saved filename.");
    }
    const options = [createLanguagePlaceholder()];
    for (const code of Object.keys(data)) {
      const baseLanguage = code.split("-")[0].toUpperCase();
      const label = Object.prototype.hasOwnProperty.call(languageNames, baseLanguage)
        ? `${languageNames[baseLanguage]} (${code})` : code;
      options.push(new Option(label, code));
    }
    languageSelect.replaceChildren(...options);
    languageSelect.value = Object.prototype.hasOwnProperty.call(data, language) ? language : "";
    translations = data;
    activeImport = { version: 2, name, language: languageSelect.value, translations: data };
    source.textContent = `Source: ${name}`;
    chooseFileButton.textContent = "Replace or reload JSON…";
    setStatus("Translations loaded. Choose the scope, then select a language to update the design.");
  }

  function showStorageError(action, message) {
    const detail = ensureSentencePunctuation(message) || "Saved file storage error.";
    rememberStatus.textContent = `${detail} ${action === "save"
      ? "Current translations remain usable; an older saved copy may remain."
      : action === "forget" ? "The saved copy was not cleared."
      : action === "forget-all" ? "Saved copies were not cleared."
      : fileId ? "You can import a JSON file to continue."
      : "Reopen the plugin before applying translations."}`;
  }

  function requestDesignContext() {
    return new Promise((resolve, reject) => {
      clearPendingTimer(pendingContext);
      const requestId = ++contextRequestId;
      const request = { requestId, resolve, reject, timer: null };
      pendingContext = request;
      try {
        postToParent({ type: "design-context-request", requestId });
        request.timer = setTimeout(() => {
          if (pendingContext !== request) return;
          pendingContext = null;
          request.reject(new Error("Timed out checking the current design page. Try again."));
        }, REQUEST_TIMEOUTS.context);
      } catch (error) {
        clearPendingTimer(request);
        pendingContext = null;
        reject(new Error("Cannot capture the current design page."));
      }
    });
  }

  function receiveDesignContext(result) {
    if (!pendingContext || result.requestId !== pendingContext.requestId) return;
    const request = pendingContext;
    clearPendingTimer(request);
    pendingContext = null;
    if (result.ok !== true || typeof result.fileId !== "string"
        || !result.fileId.length || result.fileId.length > 200
        || typeof result.pageId !== "string"
        || !result.pageId.length || result.pageId.length > 200) {
      request.reject(new Error("Cannot capture the current design page."));
      return;
    }
    request.resolve({ fileId: result.fileId, pageId: result.pageId });
  }

  function handleStorageTimeout(action) {
    if (action === "load") {
      showStorageError("load", "Timed out waiting for Penpot to respond.");
      setStatus("Plugin startup timed out waiting for Penpot. Reopen the plugin inside an open design file.", true);
      setLoading(false);
    } else if (action === "save") {
      showStorageError("save", "Timed out saving for this design file.");
    } else {
      showStorageError(action, action === "forget-all"
        ? "Timed out clearing saved files."
        : "Timed out clearing saved file.");
      setLoading(false);
      if (deferredContextRefresh && fileId && !protocolMismatch) {
        requestRecoveryStatus({ background: true });
      }
    }
  }

  function requestStorage(action) {
    if (!embedded || protocolMismatch) return;
    clearPendingTimer(pendingStorage);
    const requestId = ++storageRequestId;
    const request = { requestId, action, timer: null };
    pendingStorage = request;
    rememberStatus.textContent = action === "save" ? "Saving for this design file…"
      : action === "forget" ? "Forgetting saved file…"
      : action === "forget-all" ? "Forgetting all saved files…" : "Loading saved file…";
    let sent = false;
    try {
      postToParent({
        type: "saved-import-request", requestId, action, fileId,
        ...(action === "load" ? { protocolVersion: PROTOCOL_VERSION } : {}),
        ...(action === "save" ? { record: activeImport } : {})
      }, { allowWildcard: action === "load" && parentOrigin === null });
      sent = true;
      request.timer = setTimeout(() => {
        if (pendingStorage !== request) return;
        pendingStorage = null;
        handleStorageTimeout(action);
      }, REQUEST_TIMEOUTS.storage);
    } catch (error) {
      clearPendingTimer(request);
      pendingStorage = null;
      showStorageError(action, "Cannot send saved file request.");
    } finally {
      if (!sent && action !== "save") setLoading(false);
    }
  }

  function receiveSavedImport(result, origin) {
    if (!pendingStorage || result.requestId !== pendingStorage.requestId
        || result.action !== pendingStorage.action) return;
    const request = pendingStorage;
    const action = request.action;
    clearPendingTimer(request);
    pendingStorage = null;
    try {
      if (action === "load" && result.protocolVersion !== PROTOCOL_VERSION) {
        protocolMismatch = true;
        rememberStatus.textContent = PROTOCOL_MISMATCH_ERROR;
        setStatus(PROTOCOL_MISMATCH_ERROR, true);
        return;
      }
      if (typeof result.ok !== "boolean" || typeof result.fileId !== "string"
          || !result.fileId.length || result.fileId.length > 200
          || (action !== "load" && result.fileId !== fileId)) {
        throw new Error("Open the intended design file and reopen the plugin.");
      }
      if (action === "load") {
        if (parentOrigin === null) {
          if (!isValidParentOrigin(origin)) {
            throw new Error("Open the intended design file and reopen the plugin.");
          }
          parentOrigin = origin;
        }
        fileId = result.fileId;
        if (isValidTheme(result.theme)) applyTheme(result.theme);
      }
      if (!result.ok) throw new Error("Saved file storage is unavailable or contains invalid data.");
      if (action === "load") {
        if (result.record !== null) {
          const record = result.record;
          if (!record || typeof record !== "object" || Array.isArray(record)
              || Object.keys(record).length !== 4
              || !Object.prototype.hasOwnProperty.call(record, "version") || record.version !== 2
              || !Object.prototype.hasOwnProperty.call(record, "name")
              || !Object.prototype.hasOwnProperty.call(record, "language")
              || !Object.prototype.hasOwnProperty.call(record, "translations")
              || typeof record.language !== "string"
              || record.language.length > TRANSLATION_LIMITS.maxLanguageLength) {
            throw new Error("Invalid saved file. Import a JSON file or forget the saved copy.");
          }
          // Validate every saved field before replacing the active import.
          const data = validateDictionary(record.translations);
          let serialized;
          try {
            serialized = JSON.stringify(data);
          } catch (error) {
            throw new Error("Invalid saved file. Import a JSON file or forget the saved copy.");
          }
          if (typeof serialized !== "string" || textEncoder.encode(serialized).length > MAX_BYTES) {
            throw new Error("Translation JSON exceeds the 1 MiB limit.");
          }
          if (record.language && !Object.prototype.hasOwnProperty.call(data, record.language)) {
            throw new Error("Saved language is missing. Reimport the JSON file.");
          }
          useDictionary(data, record.name, record.language);
          source.textContent = `Source: ${record.name} (saved copy)`;
          setStatus("Saved translations loaded without applying. Review the scope, then change language or use the apply button.");
        }
      } else if (action === "forget" || action === "forget-all") {
        translations = null;
        activeImport = null;
        failedApply = null;
        fileInput.value = "";
        languageSelect.replaceChildren(createLanguagePlaceholder());
        languageSelect.value = "";
        source.textContent = "Source: no file selected";
        chooseFileButton.textContent = "Choose JSON file…";
        setStatus(action === "forget-all"
          ? "All saved files in this browser forgotten. Choose a translation JSON file to get started. Design text is unchanged."
          : "Saved file forgotten. Choose a translation JSON file to get started. Design text is unchanged.");
      }
      rememberStatus.textContent = action === "forget-all"
        ? "No saved files in this browser."
        : action === "forget" || (action === "load" && result.record === null)
          ? "No saved file for this design file." : "Saved for this design file in this browser. Never uploaded.";
    } catch (error) {
      showStorageError(action, error.message);
    } finally {
      if (action !== "save") setLoading(false);
      if (action === "load" && fileId && !protocolMismatch) {
        requestRecoveryStatus();
      } else if ((action === "forget" || action === "forget-all")
          && deferredContextRefresh && fileId && !protocolMismatch) {
        requestRecoveryStatus({ background: true });
      }
    }
  }

  function requestRecoveryStatus(options = {}) {
    if (!embedded || protocolMismatch || !fileId || !parentOrigin) return;
    deferredContextRefresh = false;
    const background = Boolean(options.background);
    if (background && pendingRecovery !== null) {
      queuedBackgroundRecovery = true;
      return;
    }
    clearPendingTimer(pendingRecovery);
    queuedBackgroundRecovery = false;
    const request = {
      requestId: ++recoveryRequestId,
      scope: scopeSelect.value,
      background,
      timer: null
    };
    pendingRecovery = request;
    updateControls();
    try {
      postToParent({
        type: "recovery-status-request",
        requestId: request.requestId,
        fileId,
        scope: request.scope
      });
      request.timer = setTimeout(() => {
        if (pendingRecovery !== request) return;
        pendingRecovery = null;
        queuedBackgroundRecovery = false;
        if (!request.background) {
          directionContext = null;
          directionSelect.value = "";
        }
        updateControls();
      }, REQUEST_TIMEOUTS.recovery);
    } catch (error) {
      clearPendingTimer(request);
      pendingRecovery = null;
      queuedBackgroundRecovery = false;
      directionContext = null;
      directionSelect.value = "";
      updateControls();
    }
  }

  function receiveRecoveryStatus(result) {
    if (!pendingRecovery || result.requestId !== pendingRecovery.requestId) return;
    const request = pendingRecovery;
    clearPendingTimer(request);
    pendingRecovery = null;
    if (request.scope === scopeSelect.value && result.ok === true
        && typeof result.restoreAvailable === "boolean"
        && typeof result.layoutStateComplete === "boolean"
        && isValidDirectionValue(result.direction)
        && isValidPageId(result.pageId)) {
      restoreAvailable = result.restoreAvailable;
      applyDirectionContext(request.scope, result.direction, result.pageId, result.layoutStateComplete);
    } else {
      directionContext = null;
      directionSelect.value = "";
    }
    updateControls();
    if (queuedBackgroundRecovery && !isBusy()) {
      queuedBackgroundRecovery = false;
      requestRecoveryStatus({ background: true });
    }
  }

  async function importTranslations() {
    const file = fileInput.files[0];
    if (!embedded || protocolMismatch || !file || isBusy()) return;
    if (!fileId || !parentOrigin) {
      fileInput.value = "";
      setStatus("Cannot import translations: Open the intended design file and reopen the plugin.", true);
      return;
    }
    clearPendingTimer(pendingStorage);
    pendingStorage = null;
    setLoading(true);
    setStatus("Checking the current design page…");
    let imported = false;
    let importContext = null;
    try {
      if (file.size > MAX_BYTES) throw new Error("Translation JSON exceeds the 1 MiB limit.");
      importContext = await requestDesignContext();
      if (importContext.fileId !== fileId) {
        throw new Error("Design file changed. Reopen the plugin before importing translations.");
      }
      setStatus("Reading translation file…");
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength > MAX_BYTES) throw new Error("Translation JSON exceeds the 1 MiB limit.");
      let text;
      try {
        text = utf8Decoder.decode(bytes);
      } catch (error) {
        throw new Error("Translation JSON must use valid UTF-8.");
      }
      const data = parseDictionary(text);
      useDictionary(data, file.name, languageSelect.value);
      requestStorage("save");
      imported = true;
    } catch (error) {
      // Allow retrying the same file after a failed import.
      fileInput.value = "";
      const detail = ensureSentencePunctuation(error && error.message) || "Invalid translation file.";
      setStatus(`Cannot import translations: ${detail} ${translations ? "Previous translations are still available." : "Choose another JSON file to continue."}`, true);
    } finally {
      setLoading(false);
    }
    if (imported && languageSelect.value && fileId) {
      applyLanguage(importContext && importContext.pageId);
    } else if (deferredContextRefresh && fileId) {
      requestRecoveryStatus({ background: true });
    }
  }

  function applyLanguage(pageId = null) {
    if (!embedded || protocolMismatch || isBusy() || !translations || !languageSelect.value
        || !fileId || !parentOrigin) return;
    sendApply({ type: "apply-language", language: languageSelect.value,
      translations, ...(pageId ? { pageId } : {}) });
  }

  function switchDirection() {
    if (!embedded || protocolMismatch || isBusy() || directionButton.disabled
        || !directionContext || !parentOrigin) return;
    const direction = reverseDirection() || directionSelect.value;
    if (direction !== "ltr" && direction !== "rtl") return;
    restoreDirectionFocus = document.activeElement === directionButton;
    directionSelect.value = direction;
    sendApply({ type: "switch-direction", direction,
      ...(scopeSelect.value === "page" ? { pageId: directionContext.pageId } : {}) });
  }

  function sendApply(request) {
    if (!embedded || protocolMismatch) return;
    clearPendingTimer(pendingRecovery);
    pendingRecovery = null;
    queuedBackgroundRecovery = false;
    deferredContextRefresh = false;
    const payload = { ...request, requestId: ++applyRequestId, fileId, scope: scopeSelect.value };
    const activeRequest = { ...payload, payload, timer: null };
    pendingApply = activeRequest;
    updateControls();
    setStatus(request.direction ? `Switching text and layout to ${request.direction.toUpperCase()}…`
      : `Applying ${request.language}…`);
    try {
      postToParent(payload);
      activeRequest.timer = setTimeout(() => {
        if (pendingApply !== activeRequest) return;
        pendingApply = null;
        if (!request.direction) failedApply = payload;
        setStatus(
          request.direction
            ? "Timed out waiting for Penpot to switch direction. Check the design before retrying."
            : "Timed out waiting for Penpot to apply translations. Check the design before retrying.",
          true
        );
        if (embedded && fileId && parentOrigin && !protocolMismatch) requestRecoveryStatus();
        else updateControls();
      }, REQUEST_TIMEOUTS.mutation);
    } catch (error) {
      clearPendingTimer(activeRequest);
      if (!request.direction) failedApply = payload;
      setStatus(request.direction ? "Cannot send direction request. Try again."
        : "Cannot send localization request. Try again.", true);
      pendingApply = null;
      updateControls();
    }
  }

  function receiveLocalizationResult(result) {
    if (!pendingApply || result.requestId !== pendingApply.requestId) return;
    const request = pendingApply;
    const direction = request.direction;
    if (result.type !== (direction ? "direction-result" : "localization-result")) return;
    clearPendingTimer(request);
    let refreshNeeded = true;
    try {
      if (typeof result.ok !== "boolean") throw new Error("Invalid localization result. Check the design before retrying.");
      if (!result.ok) {
        if (!direction) failedApply = request.payload;
        setStatus(typeof result.error === "string" ? result.error : "Localization failed.", true);
        return;
      }
      const counts = [
        result.changed,
        result.pageCount,
        result.alreadyCorrect,
        result.tagged,
        result.skipped,
        result.mainComponentSkipped,
        result.failed,
        result.failedPages,
        result.conflicts,
        result.styled,
        result.mirrored,
        result.layoutSkipped,
        result.layoutUnsupported,
        result.layoutSubtreesSkipped,
        result.styleConflicts,
        result.styleMetadataConflicts,
        result.layoutConflicts,
        result.layoutMetadataConflicts,
        result.styleFailed,
        result.styleUnsupported,
        result.layoutFailed
      ];
      const hasDirectionSnapshot = isValidDirectionValue(result.scopeDirection)
        && isValidPageId(result.pageId);
      const hasNullSnapshot = result.scopeDirection === null && result.pageId === null;
      const validMissing = Array.isArray(result.missing)
        && result.missing.every(key => typeof key === "string");
      const missingTotal = result.missingTotal === undefined
        ? (validMissing ? result.missing.length : -1)
        : result.missingTotal;
      const validEmptyValues = result.emptyValues === undefined
        || (Array.isArray(result.emptyValues) && result.emptyValues.every(key => typeof key === "string"));
      const emptyValues = Array.isArray(result.emptyValues) ? result.emptyValues : [];
      const emptyValuesTotal = result.emptyValuesTotal === undefined
        ? (validEmptyValues ? emptyValues.length : -1)
        : result.emptyValuesTotal;
      if ((direction ? result.direction !== direction : result.language !== request.language)
          || (!hasDirectionSnapshot && !hasNullSnapshot)
          || counts.some(count => !Number.isSafeInteger(count) || count < 0)
          || result.layoutUnsupported + result.layoutSubtreesSkipped !== result.layoutSkipped
          || result.styleMetadataConflicts > result.styleConflicts
          || result.layoutMetadataConflicts > result.layoutConflicts
          || result.styleFailed + result.layoutFailed > result.failed
          || !validLayoutFailureReasons(result.layoutFailureReasons, result.layoutFailed)
          || !validMissing
          || !Number.isSafeInteger(missingTotal) || missingTotal < result.missing.length
          || (missingTotal > 0 && result.missing.length === 0)
          || !validEmptyValues
          || !Number.isSafeInteger(emptyValuesTotal) || emptyValuesTotal < emptyValues.length
          || (emptyValuesTotal > 0 && emptyValues.length === 0)
          || typeof result.rtl !== "boolean"
          || typeof result.layoutMirrored !== "boolean"
          || typeof result.layoutStateComplete !== "boolean"
          || typeof result.historyFailed !== "boolean"
          || typeof result.restoreAvailable !== "boolean") {
        throw new Error("Invalid localization result. Check the design before retrying.");
      }
      restoreAvailable = result.restoreAvailable;
      if (hasDirectionSnapshot && request.scope === scopeSelect.value) {
        applyDirectionContext(request.scope, result.scopeDirection, result.pageId, result.layoutStateComplete);
        refreshNeeded = false;
      }
      const parts = direction ? [
        `${direction.toUpperCase()} requested across ${result.pageCount} page(s).`,
        `${result.styled} text layer(s) and ${result.mirrored} layout shape(s) updated.`
      ] : [
        `${result.language}: updated ${result.changed} text layer(s) across ${result.pageCount} page(s).`,
        `${result.alreadyCorrect} already matched; ${result.tagged} tagged layer(s) found.`
      ];
      if (missingTotal > 0) {
        const displayed = result.missing.slice(0, MAX_DISPLAYED_MISSING_KEYS).map(formatErrorToken);
        const remaining = missingTotal - displayed.length;
        const suffix = remaining > 0 ? `, and ${remaining} more` : "";
        parts.push(`Missing translation keys: ${displayed.join(", ")}${suffix}`);
      }
      if (!direction && emptyValuesTotal > 0) {
        const displayed = emptyValues.slice(0, MAX_DISPLAYED_MISSING_KEYS).map(formatErrorToken);
        const remaining = emptyValuesTotal - displayed.length;
        const suffix = remaining > 0 ? `, and ${remaining} more` : "";
        parts.push(`Empty translation value(s) for ${result.language} were set to a single space (Penpot does not allow empty text layers): ${displayed.join(", ")}${suffix}`);
      }
      if (result.skipped) parts.push(direction
        ? `${result.skipped} layer(s) with mixed direction or alignment were skipped.`
        : `${result.skipped} mixed-style layer(s) skipped to preserve formatting.`);
      if (result.mainComponentSkipped) parts.push(direction
        ? `${result.mainComponentSkipped} text layer(s) inside main component(s) were left unchanged.`
        : `${result.mainComponentSkipped} tagged text layer(s) inside main component(s) were left unchanged.`);
      if (!direction && result.styled) parts.push(`${result.styled} text layer(s) had RTL direction or alignment updated.`);
      if (result.styleUnsupported) parts.push(`${result.styleUnsupported} text layer(s) kept their unset direction so their original style can be preserved.`);
      if (result.layoutSubtreesSkipped) parts.push(`${result.layoutSubtreesSkipped} component/grid internal layout(s) or main component(s) were left unchanged.`);
      if (result.layoutUnsupported) parts.push(`${result.layoutUnsupported} unsupported layout target(s) were left unchanged.`);
      if (result.styleMetadataConflicts) parts.push(`${result.styleMetadataConflicts} unreadable RTL text-style metadata record(s) were left unchanged.`);
      if (result.layoutMetadataConflicts) parts.push(`${result.layoutMetadataConflicts} unreadable RTL layout metadata record(s) were left unchanged.`);
      const externalStyleConflicts = result.styleConflicts - result.styleMetadataConflicts;
      const externalLayoutConflicts = result.layoutConflicts - result.layoutMetadataConflicts;
      if (externalStyleConflicts) parts.push(`${externalStyleConflicts} externally changed text style(s) were left unchanged.`);
      if (externalLayoutConflicts) parts.push(`${externalLayoutConflicts} externally changed layout shape(s) were left unchanged.`);
      if (result.styleFailed) parts.push(`${result.styleFailed} RTL text-style property update(s) failed.`);
      if (result.layoutFailed) parts.push(`${result.layoutFailed} layout property update(s) failed: ${formatLayoutFailureReasons(result.layoutFailureReasons)}.`);
      const otherFailed = result.failed - result.styleFailed - result.layoutFailed;
      if (otherFailed) parts.push(`${otherFailed} other layer or operation update(s) failed.`);
      if (result.failedPages) parts.push(`${result.failedPages} page(s) could not be processed.`);
      if (result.conflicts) parts.push(`${result.conflicts} layer(s) changed while the operation was being prepared and were left unchanged.`);
      if (result.historyFailed) parts.push("Penpot could not finish the grouped history block. Inspect undo history before continuing.");
      const blockingFailure = otherFailed > 0 || result.failedPages > 0
        || result.conflicts > 0 || result.historyFailed;
      const warning = result.skipped > 0 || result.mainComponentSkipped > 0
        || result.layoutSkipped > 0
        || missingTotal > 0 || emptyValuesTotal > 0 || result.styleConflicts > 0
        || result.layoutConflicts > 0 || result.styleFailed > 0 || result.styleUnsupported > 0
        || result.layoutFailed > 0;
      if (!direction) failedApply = blockingFailure ? request.payload : null;
      setStatus(parts.join("\n"), blockingFailure ? "error" : warning ? "warning" : "normal");
    } catch (error) {
      if (!direction) failedApply = request.payload;
      setStatus(error.message, true);
    } finally {
      pendingApply = null;
      if (refreshNeeded) requestRecoveryStatus();
      else updateControls();
    }
  }

  function restoreLocalization() {
    if (!embedded || protocolMismatch || isBusy() || !fileId || !parentOrigin || !restoreAvailable) return;
    clearPendingTimer(pendingRecovery);
    pendingRecovery = null;
    queuedBackgroundRecovery = false;
    deferredContextRefresh = false;
    const activeRequest = { requestId: ++restoreRequestId, scope: scopeSelect.value, timer: null };
    pendingRestore = activeRequest;
    updateControls();
    setStatus("Restoring eligible text, RTL styles, and mirrored layout…");
    let sent = false;
    try {
      postToParent({
        type: "restore-localization",
        requestId: activeRequest.requestId,
        fileId,
        scope: activeRequest.scope
      });
      sent = true;
      activeRequest.timer = setTimeout(() => {
        if (pendingRestore !== activeRequest) return;
        pendingRestore = null;
        setStatus("Timed out waiting for Penpot to restore. Check the design before retrying.", true);
        if (embedded && fileId && parentOrigin && !protocolMismatch) requestRecoveryStatus();
        else updateControls();
      }, REQUEST_TIMEOUTS.mutation);
    } catch (error) {
      clearPendingTimer(activeRequest);
      setStatus("Cannot send restore request. Try again.", true);
    } finally {
      if (!sent) {
        pendingRestore = null;
        updateControls();
      }
    }
  }

  function receiveRestoreResult(result) {
    if (!pendingRestore || result.requestId !== pendingRestore.requestId) return;
    const request = pendingRestore;
    clearPendingTimer(request);
    let refreshNeeded = true;
    try {
      if (typeof result.ok !== "boolean") {
        throw new Error("Invalid restore result. Check the design before retrying.");
      }
      if (!result.ok) {
        setStatus(typeof result.error === "string" ? result.error : "Restore failed.", true);
        return;
      }
      const counts = [result.pageCount, result.failedPages, result.targeted,
        result.restored, result.skipped,
        result.conflicts, result.missingTargets, result.failed, result.stylesRestored,
        result.layoutsRestored, result.layoutSkipped, result.styleConflicts,
        result.layoutConflicts, result.layoutUnsupported, result.layoutSubtreesSkipped,
        result.styleMetadataConflicts, result.layoutMetadataConflicts,
        result.metadataConflicts, result.styleFailed, result.layoutFailed];
      const hasDirectionSnapshot = isValidDirectionValue(result.scopeDirection)
        && isValidPageId(result.pageId);
      const hasNullSnapshot = result.scopeDirection === null && result.pageId === null;
      if ((!hasDirectionSnapshot && !hasNullSnapshot)
          || counts.some(count => !Number.isSafeInteger(count) || count < 0)
          || result.layoutUnsupported + result.layoutSubtreesSkipped !== result.layoutSkipped
          || result.styleMetadataConflicts > result.styleConflicts
          || result.layoutMetadataConflicts > result.layoutConflicts
          || result.styleFailed + result.layoutFailed > result.failed
          || !validLayoutFailureReasons(result.layoutFailureReasons, result.layoutFailed)
          || typeof result.layoutMirrored !== "boolean"
          || typeof result.layoutStateComplete !== "boolean"
          || typeof result.historyFailed !== "boolean"
          || typeof result.restoreAvailable !== "boolean") {
        throw new Error("Invalid restore result. Check the design before retrying.");
      }
      restoreAvailable = result.restoreAvailable;
      if (hasDirectionSnapshot && request.scope === scopeSelect.value) {
        applyDirectionContext(request.scope, result.scopeDirection, result.pageId, result.layoutStateComplete);
        refreshNeeded = false;
      }
      const parts = [
        `Restored ${result.restored} text layer(s) across ${result.pageCount} page(s).`,
        `${result.targeted} session recovery target(s) found.`
      ];
      if (result.stylesRestored) parts.push(`Restored RTL styling on ${result.stylesRestored} text layer(s).`);
      if (result.layoutsRestored) parts.push(`Restored ${result.layoutsRestored} mirrored layout shape(s).`);
      if (result.failedPages) parts.push(`${result.failedPages} page(s) could not be processed.`);
      if (result.layoutSubtreesSkipped) parts.push(`${result.layoutSubtreesSkipped} component/grid internal layout(s) or main component(s) were left unchanged.`);
      if (result.layoutUnsupported) parts.push(`${result.layoutUnsupported} unsupported layout target(s) were left unchanged.`);
      if (result.styleMetadataConflicts) parts.push(`${result.styleMetadataConflicts} unreadable RTL text-style metadata record(s) were left unchanged.`);
      if (result.layoutMetadataConflicts) parts.push(`${result.layoutMetadataConflicts} unreadable RTL layout metadata record(s) were left unchanged.`);
      if (result.metadataConflicts) parts.push(`${result.metadataConflicts} unreadable RTL recovery metadata record(s) were left unchanged.`);
      const externalStyleConflicts = result.styleConflicts - result.styleMetadataConflicts;
      const externalLayoutConflicts = result.layoutConflicts - result.layoutMetadataConflicts;
      if (externalStyleConflicts) parts.push(`${externalStyleConflicts} externally changed text style(s) left unchanged.`);
      if (externalLayoutConflicts) parts.push(`${externalLayoutConflicts} externally changed layout shape(s) left unchanged.`);
      if (result.conflicts) parts.push(`${result.conflicts} externally changed layer(s) left unchanged.`);
      if (result.missingTargets) parts.push(`${result.missingTargets} recovery target(s) could not be restored because the corresponding layer(s) were deleted outside the plugin or otherwise missing.`);
      if (result.skipped) parts.push(`${result.skipped} mixed-style layer(s) skipped to preserve formatting.`);
      if (result.styleFailed) parts.push(`${result.styleFailed} RTL text-style property restore(s) failed.`);
      if (result.layoutFailed) parts.push(`${result.layoutFailed} layout property restore(s) failed: ${formatLayoutFailureReasons(result.layoutFailureReasons)}.`);
      const otherFailed = result.failed - result.styleFailed - result.layoutFailed;
      if (otherFailed) parts.push(`${otherFailed} other layer or operation restore(s) failed.`);
      if (result.historyFailed) parts.push("Penpot could not finish the grouped history block. Inspect undo history before continuing.");
      const warning = result.conflicts > 0 || result.styleConflicts > 0
        || result.layoutConflicts > 0 || result.missingTargets > 0
        || result.skipped > 0 || result.layoutSkipped > 0
        || result.metadataConflicts > 0 || result.styleFailed > 0
        || result.layoutFailed > 0;
      const blockingFailure = otherFailed > 0 || result.failedPages > 0
        || result.historyFailed;
      setStatus(parts.join("\n"), blockingFailure ? "error" : warning ? "warning" : "normal");
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      pendingRestore = null;
      if (refreshNeeded) requestRecoveryStatus();
      else updateControls();
    }
  }

  languageSelect.addEventListener("change", () => {
    if (!embedded || protocolMismatch || isBusy() || !activeImport) return;
    activeImport = { ...activeImport, language: languageSelect.value };
    updateControls();
    requestStorage("save");
    if (languageSelect.value) applyLanguage();
    else setStatus("Choose a language to update the design.");
  });
  applyButton.addEventListener("click", () => {
    if (applyButton.disabled) return;
    restoreApplyFocus = document.activeElement === applyButton;
    applyLanguage();
  });
  restoreButton.addEventListener("click", () => {
    if (restoreButton.disabled) return;
    restoreRestoreFocus = document.activeElement === restoreButton;
    restoreLocalization();
  });
  directionSelect.addEventListener("change", updateControls);
  directionButton.addEventListener("click", switchDirection);
  forgetButton.addEventListener("click", () => {
    if (!embedded || protocolMismatch || isBusy() || !fileId || !parentOrigin) return;
    setLoading(true);
    requestStorage("forget");
  });
  forgetAllButton.addEventListener("click", () => {
    if (!embedded || protocolMismatch || isBusy() || !fileId || !parentOrigin) return;
    setLoading(true);
    requestStorage("forget-all");
  });
  scopeSelect.addEventListener("change", () => {
    if (!embedded || protocolMismatch || isBusy()) return;
    directionContext = null;
    directionSelect.value = "";
    requestRecoveryStatus();
    if (!translations) return;
    if (!languageSelect.value) setStatus("Scope changed. Select a language to update the design.");
    else setStatus("Scope changed. Apply the selected language to this scope.");
  });
  chooseFileButton.addEventListener("click", () => {
    if (!embedded || protocolMismatch || isBusy()) return;
    // The active filename is shown separately, so allow reselecting the same file.
    fileInput.value = "";
    fileInput.click();
  });
  fileInput.addEventListener("change", importTranslations);

  window.addEventListener("message", (event) => {
    if (!embedded || protocolMismatch || event.source !== window.parent) return;
    const origin = event.origin;
    if (parentOrigin !== null) {
      if (origin !== parentOrigin) return;
    } else if (!isValidParentOrigin(origin)) {
      return;
    }
    const result = event.data;
    if (result && result.type === "saved-import-result") {
      receiveSavedImport(result, origin);
      return;
    }
    if (parentOrigin === null) return;
    if (result && result.type === "theme-changed") {
      applyTheme(result.theme);
      return;
    }
    if (result && result.type === "design-context-result") {
      receiveDesignContext(result);
      return;
    }
    if (result && result.type === "recovery-status-result") {
      receiveRecoveryStatus(result);
      return;
    }
    if (result && result.type === "restore-result") {
      receiveRestoreResult(result);
      return;
    }
    if (result?.type === "design-context-changed") {
      if (pendingApply !== null || pendingRestore !== null) return;
      if (loading || pendingContext !== null) {
        deferredContextRefresh = true;
        return;
      }
      requestRecoveryStatus({ background: true });
    } else if (result?.type === "localization-result" || result?.type === "direction-result") {
      receiveLocalizationResult(result);
    }
  });

  applyTheme(readInitialTheme());

  if (!embedded) {
    rememberStatus.textContent = "Saved files are only available inside Penpot.";
    setStatus("Open this plugin inside Penpot. Standalone browser viewing is not supported.", true);
    updateControls();
  } else {
    setLoading(true);
    requestStorage("load");
  }
})();
