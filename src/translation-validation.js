// Translation and saved-import rules work on plain data independently of Penpot storage.
// Keep aligned with plugin/ui.js and README.md#translation-json.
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

const STORAGE_LIMITS = {
  maxTotalBytes: 1536 * 1024,
  maxSavedFiles: 20,
  maxLegacyStoredLength: 6 * TRANSLATION_LIMITS.maxBytes + 8192,
  maxStoredBytes: TRANSLATION_LIMITS.maxBytes + 8192,
  maxMonotonicTimestamp: Number.MAX_SAFE_INTEGER - 1000000
};

function createTranslationValidation(ErrorType = Error) {
  const MAX_BYTES = TRANSLATION_LIMITS.maxBytes;
  let textEncoder = null;
  if (typeof TextEncoder === "function") {
    try {
      const candidate = new TextEncoder();
      if (candidate && typeof candidate.encode === "function") {
        textEncoder = candidate;
      }
    } catch (error) {
      textEncoder = null;
    }
  }

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  function utf8ByteLengthFallback(value) {
    let bytes = 0;
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      if (code <= 0x7f) {
        bytes += 1;
      } else if (code <= 0x7ff) {
        bytes += 2;
      } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
        const next = value.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          index += 1;
        } else {
          // Lone high surrogate encodes as U+FFFD (3 bytes in UTF-8).
          bytes += 3;
        }
      } else {
        // BMP >= 0x800 or lone surrogate (U+FFFD) encodes as 3 bytes in UTF-8.
        bytes += 3;
      }
    }
    return bytes;
  }

  function utf8ByteLength(value) {
    if (textEncoder) return textEncoder.encode(value).length;
    return utf8ByteLengthFallback(value);
  }

  function isValidTimestamp(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  function clonePlainMap(source) {
    const copy = {};
    for (const key of Object.keys(source)) {
      Object.defineProperty(copy, key, {
        value: source[key],
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return copy;
  }

  function cloneTranslations(translations) {
    const copy = {};
    for (const language of Object.keys(translations)) {
      Object.defineProperty(copy, language, {
        value: clonePlainMap(translations[language]),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return copy;
  }

  function validateSavedImport(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)
        || Object.keys(record).length !== 4
        || !hasOwn(record, "version") || record.version !== 2
        || !hasOwn(record, "name") || typeof record.name !== "string" || !record.name.length
        || record.name.length > TRANSLATION_LIMITS.maxSavedNameLength
        || !hasOwn(record, "language") || typeof record.language !== "string"
        || record.language.length > TRANSLATION_LIMITS.maxLanguageLength
        || !hasOwn(record, "translations")) {
      throw new ErrorType("Invalid saved import.");
    }
    validateTranslations(record.translations, record.language, true);
    return {
      version: 2,
      name: record.name,
      language: record.language,
      translations: cloneTranslations(record.translations)
    };
  }

  function validateLegacySavedImport(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)
        || Object.keys(record).length !== 4
        || !hasOwn(record, "version") || record.version !== 1
        || !hasOwn(record, "name") || typeof record.name !== "string" || !record.name.length
        || record.name.length > TRANSLATION_LIMITS.maxSavedNameLength
        || !hasOwn(record, "text") || typeof record.text !== "string"
        || record.text.length > MAX_BYTES || utf8ByteLength(record.text) > MAX_BYTES
        || !hasOwn(record, "language") || typeof record.language !== "string"
        || record.language.length > TRANSLATION_LIMITS.maxLanguageLength) {
      throw new ErrorType("Invalid saved import.");
    }
    const data = JSON.parse(record.text.replace(/^\uFEFF/, ""));
    return validateSavedImport({
      version: 2,
      name: record.name,
      language: record.language,
      translations: data
    });
  }

  function validateTranslations(translations, selectedLanguage, allowEmptySelection = false) {
    if (!translations || typeof translations !== "object" || Array.isArray(translations)) {
      throw new ErrorType("Invalid translation dictionary.");
    }
    const languages = Object.keys(translations);
    if (!languages.length || languages.length > TRANSLATION_LIMITS.maxLanguages) {
      throw new ErrorType("Invalid language count.");
    }
    let entries = 0;
    for (const language of languages) {
      if (language.length > TRANSLATION_LIMITS.maxLanguageLength
          || !TRANSLATION_LIMITS.languageCodePattern.test(language)) {
        throw new ErrorType("Invalid language code.");
      }
      const strings = translations[language];
      if (!strings || typeof strings !== "object" || Array.isArray(strings)) {
        throw new ErrorType("Invalid translation map.");
      }
      const keys = Object.keys(strings);
      entries += keys.length;
      if (entries > TRANSLATION_LIMITS.maxEntries || keys.some(key => !key.trim() || key !== key.trim()
          || key.length > TRANSLATION_LIMITS.maxKeyLength || typeof strings[key] !== "string"
          || strings[key].length > TRANSLATION_LIMITS.maxValueLength)) {
        throw new ErrorType("Invalid translation entries.");
      }
    }
    let serialized;
    try {
      serialized = JSON.stringify(translations);
    } catch (error) {
      throw new ErrorType("Invalid translation dictionary.");
    }
    if (typeof serialized !== "string"
        || utf8ByteLength(serialized) > MAX_BYTES) {
      throw new ErrorType("Translation dictionary exceeds the 1 MiB limit.");
    }
    if (allowEmptySelection && selectedLanguage === "") return null;
    if (typeof selectedLanguage !== "string"
        || selectedLanguage.length > TRANSLATION_LIMITS.maxLanguageLength
        || !TRANSLATION_LIMITS.languageCodePattern.test(selectedLanguage)
        || !hasOwn(translations, selectedLanguage)) {
      throw new ErrorType("Missing translations for the selected language.");
    }
    return translations[selectedLanguage];
  }

  function encodeSavedImport(record, lastUsedAt) {
    if (!isValidTimestamp(lastUsedAt)) throw new ErrorType("Invalid saved import.");
    return JSON.stringify({
      version: 2,
      name: record.name,
      language: record.language,
      translations: record.translations,
      lastUsedAt
    });
  }

  function decodeSavedImport(stored) {
    // Legacy v1 records double-encoded JSON text and could expand up to sixfold.
    const empty = stored === null || stored === undefined || stored === "";
    if (empty) return null;
    if (typeof stored !== "string" || stored.length > STORAGE_LIMITS.maxLegacyStoredLength) {
      throw new ErrorType("Invalid saved import.");
    }
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !hasOwn(parsed, "version")) {
      throw new ErrorType("Invalid saved import.");
    }
    if (parsed.version === 2) {
      if (Object.keys(parsed).length !== 5
          || !hasOwn(parsed, "name") || !hasOwn(parsed, "language")
          || !hasOwn(parsed, "translations")
          || !hasOwn(parsed, "lastUsedAt") || !isValidTimestamp(parsed.lastUsedAt)
          || utf8ByteLength(stored) > STORAGE_LIMITS.maxStoredBytes) {
        throw new ErrorType("Invalid saved import.");
      }
      const record = validateSavedImport({
        version: 2,
        name: parsed.name,
        language: parsed.language,
        translations: parsed.translations
      });
      return { record, migrated: false, lastUsedAt: parsed.lastUsedAt };
    }
    if (parsed.version === 1) {
      return { record: validateLegacySavedImport(parsed), migrated: true, lastUsedAt: 0 };
    }
    throw new ErrorType("Invalid saved import.");
  }

  function inspectStoredMetadata(key, raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    const size = utf8ByteLength(key) + (typeof raw === "string" ? utf8ByteLength(raw) : 0);
    if (typeof raw !== "string" || raw.length > STORAGE_LIMITS.maxLegacyStoredLength) {
      return { key, size, lastUsedAt: -1, corrupt: true };
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && hasOwn(parsed, "version")) {
        if (parsed.version === 2 && Object.keys(parsed).length === 5
            && hasOwn(parsed, "lastUsedAt") && isValidTimestamp(parsed.lastUsedAt)) {
          return { key, size, lastUsedAt: parsed.lastUsedAt, corrupt: false };
        }
        if (parsed.version === 1 && Object.keys(parsed).length === 4
            && hasOwn(parsed, "text") && typeof parsed.text === "string") {
          return { key, size, lastUsedAt: 0, corrupt: false };
        }
      }
    } catch (error) {
      // Treat unparseable stored entries as corrupt eviction candidates.
    }
    return { key, size, lastUsedAt: -1, corrupt: true };
  }

  function planStorageEvictions(entries, incomingSize) {
    const ordered = entries.slice().sort((left, right) => {
      if (left.corrupt !== right.corrupt) return left.corrupt ? -1 : 1;
      if (left.lastUsedAt !== right.lastUsedAt) return left.lastUsedAt - right.lastUsedAt;
      if (left.size !== right.size) return right.size - left.size;
      return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
    });
    let totalBytes = incomingSize + ordered.reduce((sum, entry) => sum + entry.size, 0);
    let totalCount = 1 + ordered.length;
    const evict = [];
    let index = 0;
    while (index < ordered.length
        && (totalBytes > STORAGE_LIMITS.maxTotalBytes || totalCount > STORAGE_LIMITS.maxSavedFiles)) {
      const candidate = ordered[index++];
      evict.push(candidate);
      totalBytes -= candidate.size;
      totalCount -= 1;
    }
    return { evict, remaining: ordered.slice(index), totalBytes, totalCount };
  }

  return {
    decodeSavedImport,
    encodeSavedImport,
    inspectStoredMetadata,
    planStorageEvictions,
    utf8ByteLength,
    validateSavedImport,
    validateTranslations
  };
}
