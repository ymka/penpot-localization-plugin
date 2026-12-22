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

function createTranslationValidation(ErrorType = Error) {
  const MAX_BYTES = TRANSLATION_LIMITS.maxBytes;
  const textEncoder = new TextEncoder();

  function validateSavedImport(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)
        || Object.keys(record).length !== 4 || record.version !== 1
        || typeof record.name !== "string" || !record.name.length
        || record.name.length > TRANSLATION_LIMITS.maxSavedNameLength
        || typeof record.text !== "string" || record.text.length > MAX_BYTES
        || textEncoder.encode(record.text).length > MAX_BYTES
        || typeof record.language !== "string"
        || record.language.length > TRANSLATION_LIMITS.maxLanguageLength) {
      throw new ErrorType("Invalid saved import.");
    }
    const data = JSON.parse(record.text.replace(/^\uFEFF/, ""));
    validateTranslations(data, record.language, true);
    return { version: 1, name: record.name, text: record.text, language: record.language };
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
        || textEncoder.encode(serialized).length > MAX_BYTES) {
      throw new ErrorType("Translation dictionary exceeds the 1 MiB limit.");
    }
    if (allowEmptySelection && selectedLanguage === "") return null;
    if (typeof selectedLanguage !== "string"
        || selectedLanguage.length > TRANSLATION_LIMITS.maxLanguageLength
        || !TRANSLATION_LIMITS.languageCodePattern.test(selectedLanguage)
        || !Object.prototype.hasOwnProperty.call(translations, selectedLanguage)) {
      throw new ErrorType("Missing translations for the selected language.");
    }
    return translations[selectedLanguage];
  }

  function decodeSavedImport(stored) {
    // JSON escaping can expand a 1 MiB source up to sixfold.
    const empty = stored === null || stored === undefined || stored === "";
    if (!empty && (typeof stored !== "string"
        || stored.length > 6 * MAX_BYTES + 8192)) throw new ErrorType("Invalid saved import.");
    return empty ? null : validateSavedImport(JSON.parse(stored));
  }

  return { decodeSavedImport, validateSavedImport, validateTranslations };
}
