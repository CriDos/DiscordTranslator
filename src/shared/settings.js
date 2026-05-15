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

  // Languages and English labels.
  const FALLBACK_TRANSLATE_LANGUAGES = Object.freeze([["en", "English"]]);
  const GOOGLE_TRANSLATE_LANGUAGES =
    Array.isArray(global.DiscordTranslator?.GOOGLE_TRANSLATE_LANGUAGES) &&
      global.DiscordTranslator.GOOGLE_TRANSLATE_LANGUAGES.length ?
      global.DiscordTranslator.GOOGLE_TRANSLATE_LANGUAGES :
      FALLBACK_TRANSLATE_LANGUAGES;
  const GOOGLE_TRANSLATE_LANGUAGE_ALIASES = global.DiscordTranslator?.GOOGLE_TRANSLATE_LANGUAGE_ALIASES || {};
  const LANGUAGE_LABEL_COLLATOR = global.Intl?.Collator ?
    new Intl.Collator("en", { numeric: true, sensitivity: "base" }) :
    null;
  const SORTED_TRANSLATE_LANGUAGES = Object.freeze([...GOOGLE_TRANSLATE_LANGUAGES].sort(compareLanguageOptions));
  const LANGUAGES = SORTED_TRANSLATE_LANGUAGES;
  const LANGUAGE_VALUES = new Map(GOOGLE_TRANSLATE_LANGUAGES.map(([value]) => [normalizeLang(value), value]));
  const LANGUAGE_ALIAS_VALUES = new Map(
    Object.entries(GOOGLE_TRANSLATE_LANGUAGE_ALIASES)
      .map(([alias, value]) => [normalizeLang(alias), LANGUAGE_VALUES.get(normalizeLang(value)) || ""])
      .filter(([, value]) => Boolean(value))
  );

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
      const defaults = this.getDefaults();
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
      const defaults = { ...this.getDefaults(), ...overrides };
      const stored = await this.storage.get(defaults);
      return sanitizeSettings({ ...defaults, ...stored }, defaults);
    }

    async save(next) {
      const current = await this.load();
      await this.storage.set(pickSettings(sanitizeSettings({ ...current, ...next }, this.getDefaults())));
    }

    async reset() {
      await this.storage.set(this.getDefaults());
    }

    getDefaults() {
      return {
        ...DEFAULT_SETTINGS,
        yourLanguage: getSupportedLocaleLanguage(global.chrome?.i18n?.getUILanguage?.()) ||
          DEFAULT_SETTINGS.yourLanguage
      };
    }
  }

  function fillLanguageSelect(select, includeAuto) {
    select.replaceChildren();

    const options = includeAuto ? [["auto", "Auto"], ...LANGUAGES] : LANGUAGES;
    for (const [value, label] of options) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = languageLabel(value, label);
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

  function languageLabel(value, fallback) {
    return fallback || value;
  }

  function compareLanguageOptions(left, right) {
    const labelOrder = LANGUAGE_LABEL_COLLATOR ?
      LANGUAGE_LABEL_COLLATOR.compare(left[1], right[1]) :
      String(left[1]).localeCompare(String(right[1]));
    if (labelOrder !== 0) {
      return labelOrder;
    }

    return String(left[0]).localeCompare(String(right[0]));
  }

  function normalizeText(text) {
    return String(text).replace(/\u00a0/g, " ").trim();
  }

  function normalizeLang(lang) {
    const value = String(lang || "").trim().replace(/_/g, "-").toLowerCase();
    return value;
  }

  function canonicalLanguage(lang) {
    const value = normalizeLang(lang);
    const aliases = {
      iw: "he",
      in: "id",
      jw: "jv",
      tl: "fil",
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
      DEFAULT_SETTINGS.contactLanguage
    );
    next.yourLanguage = resolveYourLanguage(
      settings.yourLanguage,
      defaults.yourLanguage || DEFAULT_SETTINGS.yourLanguage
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

  function sanitizeLanguage(value, fallback, hardFallback) {
    const lang = getSupportedLanguageValue(value, false);
    if (lang) {
      return lang;
    }

    const fallbackLang = getSupportedLanguageValue(fallback, false);
    if (fallbackLang) {
      return fallbackLang;
    }

    return getSupportedLanguageValue(hardFallback, false) || DEFAULT_SETTINGS.contactLanguage;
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
    return Boolean(getSupportedLanguageValue(value, allowAuto));
  }

  function getSupportedLanguageValue(value, allowAuto) {
    const lang = normalizeLang(value);
    if (lang === "auto") {
      return allowAuto ? "auto" : "";
    }

    return getConcreteLanguageValue(lang);
  }

  function getSupportedLocaleLanguage(value) {
    return getConcreteLanguageValue(normalizeLang(value));
  }

  function resolveYourLanguage(value, fallback = "auto") {
    const language = resolveConcreteLanguage(value);
    if (language && language !== "auto") {
      return language;
    }

    const fallbackLanguage = resolveConcreteLanguage(fallback);
    if (fallbackLanguage && fallbackLanguage !== "auto") {
      return fallbackLanguage;
    }

    return DEFAULT_SETTINGS.yourLanguage;
  }

  function resolveConcreteLanguage(value) {
    const lang = normalizeLang(value);
    if (lang === "auto") {
      return getSupportedLocaleLanguage(global.chrome?.i18n?.getUILanguage?.()) ||
        DEFAULT_SETTINGS.yourLanguage;
    }

    return getConcreteLanguageValue(lang);
  }

  function getConcreteLanguageValue(lang) {
    if (!lang) {
      return "";
    }

    const direct = LANGUAGE_VALUES.get(lang) || LANGUAGE_ALIAS_VALUES.get(lang);
    if (direct) {
      return direct;
    }

    const localeAlias = getLocaleLanguageAlias(lang);
    if (localeAlias) {
      return localeAlias;
    }

    const base = lang.split("-")[0];
    return base !== lang ? (LANGUAGE_VALUES.get(base) || LANGUAGE_ALIAS_VALUES.get(base) || "") : "";
  }

  function getLocaleLanguageAlias(lang) {
    const parts = lang.split("-");
    if (parts[0] !== "zh") {
      return "";
    }

    const subtags = new Set(parts.slice(1));
    if (subtags.has("hant") || subtags.has("tw") || subtags.has("hk") || subtags.has("mo")) {
      return LANGUAGE_VALUES.get("zh-tw") || "";
    }

    if (subtags.has("hans") || subtags.has("cn") || subtags.has("sg")) {
      return LANGUAGE_VALUES.get("zh-cn") || "";
    }

    return "";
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
    getSupportedLanguageValue,
    i18nMessage,
    isSameLanguage,
    isSupportedLanguage,
    normalizeLang,
    normalizeText,
    resolveYourLanguage,
    sanitizeSettings,
    shouldTranslateText
  };
})(globalThis);
