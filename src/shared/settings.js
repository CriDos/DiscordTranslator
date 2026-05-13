(function initShared(global) {
  // Defaults and storage keys.
  const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    yourLanguage: "en",
    contactLanguage: "en",
    bilingual: false,
    messageStyle: "framed",
    forumTranslate: true,
    channelTranslate: true,
    controlTranslate: true,
    debugLogging: false
  });
  const SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS));
  const TRANSLATION_RETRY_DELAY_MS = 15000;

  // Languages and localized labels.
  const LANGUAGES = Object.freeze([
    ["auto", "Auto"],
    ["en", "English"],
    ["ru", "Russian"],
    ["uk", "Ukrainian"],
    ["de", "German"],
    ["fr", "French"],
    ["es", "Spanish"],
    ["it", "Italian"],
    ["pt", "Portuguese"],
    ["pl", "Polish"],
    ["tr", "Turkish"],
    ["nl", "Dutch"],
    ["sv", "Swedish"],
    ["fi", "Finnish"],
    ["cs", "Czech"],
    ["ja", "Japanese"],
    ["ko", "Korean"],
    ["zh-CN", "Chinese Simplified"],
    ["zh-TW", "Chinese Traditional"],
    ["ar", "Arabic"],
    ["hi", "Hindi"]
  ]);
  const LANGUAGE_VALUES = new Map(LANGUAGES.map(([value]) => [value.toLowerCase(), value]));
  const LANGUAGE_MESSAGE_KEYS = Object.freeze({
    auto: "languageAuto",
    en: "languageEnglish",
    ru: "languageRussian",
    uk: "languageUkrainian",
    de: "languageGerman",
    fr: "languageFrench",
    es: "languageSpanish",
    it: "languageItalian",
    pt: "languagePortuguese",
    pl: "languagePolish",
    tr: "languageTurkish",
    nl: "languageDutch",
    sv: "languageSwedish",
    fi: "languageFinnish",
    cs: "languageCzech",
    ja: "languageJapanese",
    ko: "languageKorean",
    "zh-CN": "languageChineseSimplified",
    "zh-TW": "languageChineseTraditional",
    ar: "languageArabic",
    hi: "languageHindi"
  });

  // Message display styles.
  const MESSAGE_STYLES = Object.freeze([
    {
      value: "framed",
      labelKey: "messageStyleFramed",
      fallback: "Framed"
    },
    {
      value: "original",
      labelKey: "messageStyleOriginal",
      fallback: "Original"
    },
    {
      value: "original-muted",
      labelKey: "messageStyleOriginalMuted",
      fallback: "Cool"
    }
  ]);
  const MESSAGE_STYLE_VALUES = new Set(MESSAGE_STYLES.map((style) => style.value));

  class SettingsStore {
    constructor(storageArea) {
      this.storage = storageArea;
    }

    async ensureDefaults() {
      const defaults = this.getDefaultsWithLocale();
      const current = await this.storage.get(Object.keys(defaults));
      const missing = {};

      for (const [key, value] of Object.entries(defaults)) {
        if (current[key] === undefined) {
          missing[key] = value;
        }
      }

      if (Object.keys(missing).length) {
        await this.storage.set(missing);
      }

      const next = sanitizeSettings({ ...defaults, ...current, ...missing }, defaults);
      const repaired = {};
      for (const key of Object.keys(defaults)) {
        if (next[key] !== current[key] && current[key] !== undefined) {
          repaired[key] = next[key];
        }
      }

      if (Object.keys(repaired).length) {
        await this.storage.set(repaired);
      }

      return next;
    }

    async load(overrides = {}) {
      const defaults = { ...this.getDefaultsWithLocale(), ...overrides };
      const stored = await this.storage.get(defaults);
      return sanitizeSettings({ ...defaults, ...stored }, defaults);
    }

    async save(next) {
      const current = await this.load();
      await this.storage.set(pickSettings(sanitizeSettings({ ...current, ...next }, this.getDefaultsWithLocale())));
    }

    async reset() {
      await this.storage.set(this.getDefaultsWithLocale());
    }

    getDefaultsWithLocale() {
      const language = getSupportedLocaleLanguage(global.chrome?.i18n?.getUILanguage?.());
      return {
        ...DEFAULT_SETTINGS,
        yourLanguage: language || DEFAULT_SETTINGS.yourLanguage
      };
    }
  }

  function fillLanguageSelect(select, includeAuto) {
    select.replaceChildren();

    for (const [value, label] of LANGUAGES) {
      if (value === "auto" && !includeAuto) {
        continue;
      }

      const option = document.createElement("option");
      option.value = value;
      option.textContent = i18nMessage(LANGUAGE_MESSAGE_KEYS[value], null, label);
      select.appendChild(option);
    }
  }

  function fillMessageStyleSelect(select) {
    fillOptionSelect(select, MESSAGE_STYLES);
  }

  function fillOptionSelect(select, options) {
    select.replaceChildren();

    for (const optionData of options) {
      const option = document.createElement("option");
      option.value = optionData.value;
      option.textContent = i18nMessage(optionData.labelKey, null, optionData.fallback);
      select.appendChild(option);
    }
  }

  function i18nMessage(key, substitutions = null, fallback = "") {
    if (!key) {
      return fallback;
    }

    try {
      return global.chrome?.i18n?.getMessage?.(key, substitutions) || fallback || key;
    } catch {
      return fallback || key;
    }
  }

  function normalizeText(text) {
    return String(text).replace(/\u00a0/g, " ").trim();
  }

  function normalizeLang(lang) {
    const value = String(lang || "").trim().toLowerCase();
    return value;
  }

  function canonicalLanguage(lang) {
    const value = normalizeLang(lang);
    const aliases = {
      iw: "he",
      in: "id",
      jw: "jv",
      "zh-cn": "zh",
      "zh-tw": "zh",
      "zh-hans": "zh",
      "zh-hant": "zh"
    };

    return aliases[value] || aliases[value.split("-")[0]] || value.split("-")[0];
  }

  function isSameLanguage(left, right) {
    const a = canonicalLanguage(left);
    const b = canonicalLanguage(right);
    return a !== "auto" && a !== "und" && a === b;
  }

  function shouldTranslateText(text) {
    const value = String(text).trim();
    return value.length > 1 && /[\p{L}\p{N}]/u.test(value) ||
      /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u.test(value);
  }

  function sanitizeSettings(settings, defaults = DEFAULT_SETTINGS) {
    const next = {};

    next.enabled = coerceBoolean(settings.enabled, defaults.enabled);
    next.bilingual = coerceBoolean(settings.bilingual, defaults.bilingual);
    next.forumTranslate = coerceBoolean(settings.forumTranslate, defaults.forumTranslate);
    next.channelTranslate = coerceBoolean(settings.channelTranslate, defaults.channelTranslate);
    next.controlTranslate = coerceBoolean(settings.controlTranslate, defaults.controlTranslate);
    next.debugLogging = coerceBoolean(settings.debugLogging, defaults.debugLogging);
    next.messageStyle = sanitizeMessageStyle(
      settings.messageStyle,
      defaults.messageStyle || DEFAULT_SETTINGS.messageStyle
    );

    next.contactLanguage = sanitizeLanguage(
      settings.contactLanguage,
      defaults.contactLanguage || DEFAULT_SETTINGS.contactLanguage,
      false
    );
    next.yourLanguage = sanitizeLanguage(
      settings.yourLanguage,
      defaults.yourLanguage || DEFAULT_SETTINGS.yourLanguage,
      false
    );

    return next;
  }

  function pickSettings(settings) {
    const next = {};
    for (const key of SETTING_KEYS) {
      next[key] = settings[key];
    }
    return next;
  }

  function sanitizeLanguage(value, fallback, allowAuto) {
    const lang = normalizeLang(value);
    if (isSupportedLanguage(lang, allowAuto)) {
      return LANGUAGE_VALUES.get(lang) || lang;
    }

    const fallbackLang = normalizeLang(fallback);
    if (isSupportedLanguage(fallbackLang, allowAuto)) {
      return LANGUAGE_VALUES.get(fallbackLang) || fallbackLang;
    }

    return DEFAULT_SETTINGS.yourLanguage;
  }

  function sanitizeMessageStyle(value, fallback) {
    if (MESSAGE_STYLE_VALUES.has(value)) {
      return value;
    }

    if (MESSAGE_STYLE_VALUES.has(fallback)) {
      return fallback;
    }

    return DEFAULT_SETTINGS.messageStyle;
  }

  function isSupportedLanguage(value, allowAuto) {
    const lang = normalizeLang(value);
    if (lang === "auto") {
      return Boolean(allowAuto);
    }

    return LANGUAGE_VALUES.has(lang);
  }

  function getSupportedLocaleLanguage(value) {
    const full = normalizeLang(value);
    if (isSupportedLanguage(full, false)) {
      return LANGUAGE_VALUES.get(full);
    }

    const base = full.split("-")[0];
    return isSupportedLanguage(base, false) ? LANGUAGE_VALUES.get(base) : "";
  }

  function coerceBoolean(value, fallback) {
    if (typeof value === "boolean") {
      return value;
    }

    if (value === "true") {
      return true;
    }

    if (value === "false") {
      return false;
    }

    return Boolean(fallback);
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    DEFAULT_SETTINGS,
    LANGUAGES,
    MESSAGE_STYLES,
    TRANSLATION_RETRY_DELAY_MS,
    SettingsStore,
    canonicalLanguage,
    fillLanguageSelect,
    fillMessageStyleSelect,
    i18nMessage,
    isSameLanguage,
    isSupportedLanguage,
    normalizeLang,
    normalizeText,
    sanitizeSettings,
    shouldTranslateText
  };
})(globalThis);
