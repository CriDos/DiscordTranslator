(function initTranslationTextUtils(global) {
  const {
    canonicalLanguage,
    isSameLanguage,
    normalizeText
  } = global.DiscordTranslator;

  // Language detection and skip heuristics.
  const TARGET_SKIP_PERCENTAGE = 45;
  const NATIVE_SKIP_TEXT_LENGTH = 24;

  // Text protection.
  const URI_TOKEN_PATTERN = String.raw`[a-z][a-z0-9+.-]*:(?://)?[^\s<>"']+`;
  const PROTOCOL_RELATIVE_URL_PATTERN = String.raw`//[^\s<>"']+`;
  const DISCORD_SNOWFLAKE_PATTERN = String.raw`<[@#!&]?\d+>`;
  const DISCORD_HANDLE_PATTERN = String.raw`[@#][^\s<>,.;:!?()[\]{}"']+`;
  const INLINE_PLACEHOLDER_PATTERN = String.raw`\bDTINLINE\d+\b`;
  const PROTECTED_TOKEN_PATTERN = new RegExp([
    URI_TOKEN_PATTERN,
    PROTOCOL_RELATIVE_URL_PATTERN,
    DISCORD_SNOWFLAKE_PATTERN,
    DISCORD_HANDLE_PATTERN,
    INLINE_PLACEHOLDER_PATTERN
  ].join("|"), "giu");

  function sameMeaning(left, right) {
    const clean = (value) => String(value).replace(/[\s\p{P}]/gu, "").toUpperCase();
    return clean(left) === clean(right);
  }

  function canSkip(text, to, detected) {
    if (isNativeShort(text, to) && canTrustNativeShortSkip(text, to, detected)) {
      return true;
    }

    if (hasForeignScript(text, to)) {
      return false;
    }

    return isSameLanguage(detected.language, to) && detected.percentage >= TARGET_SKIP_PERCENTAGE;
  }

  function canTrustNativeShortSkip(text, to, detected) {
    if (!isHanOnly(text) || !expectedScripts(to).has("han")) {
      return true;
    }

    return detected.confident && isSameLanguage(detected.language, to);
  }

  function hasForeignScript(text, to) {
    const expected = expectedScripts(to);
    const scripts = findScripts(text);

    for (const script of scripts) {
      if (script !== "latin" && !expected.has(script)) {
        return true;
      }
    }

    return !expected.has("latin") && hasLatinPhrase(text);
  }

  function isNativeShort(text, to) {
    const expected = expectedScripts(to);
    if (expected.has("latin")) {
      return false;
    }

    const cleaned = stripSafeTokens(text);
    if (cleaned.length > NATIVE_SKIP_TEXT_LENGTH) {
      return false;
    }

    const scripts = findScripts(cleaned);
    if (!scripts.size) {
      return false;
    }

    let hasExpected = false;
    for (const script of scripts) {
      if (expected.has(script)) {
        hasExpected = true;
        continue;
      }
      if (script !== "latin") {
        return false;
      }
    }

    return hasExpected && !hasLatinPhrase(cleaned);
  }

  function expectedScripts(lang) {
    const language = canonicalLanguage(lang);
    const scriptsByLanguage = {
      ar: ["arabic"],
      hi: ["devanagari"],
      ja: ["han", "hiragana", "katakana"],
      ko: ["hangul"],
      ru: ["cyrillic"],
      uk: ["cyrillic"],
      zh: ["han"]
    };

    return new Set(scriptsByLanguage[language] || ["latin"]);
  }

  function findScripts(text) {
    const scripts = new Set();
    const checks = [
      ["arabic", /\p{Script=Arabic}/u],
      ["cyrillic", /\p{Script=Cyrillic}/u],
      ["devanagari", /\p{Script=Devanagari}/u],
      ["han", /\p{Script=Han}/u],
      ["hangul", /\p{Script=Hangul}/u],
      ["hiragana", /\p{Script=Hiragana}/u],
      ["katakana", /\p{Script=Katakana}/u],
      ["latin", /\p{Script=Latin}/u]
    ];

    for (const [script, pattern] of checks) {
      if (pattern.test(text)) {
        scripts.add(script);
      }
    }

    return scripts;
  }

  function isHanOnly(text) {
    const scripts = findScripts(stripSafeTokens(text));
    return scripts.size === 1 && scripts.has("han");
  }

  function hasLatinPhrase(text) {
    const cleaned = stripSafeTokens(text);
    return /\b[a-z][a-z0-9'-]{2,}\b(?:[\s,;:!?()[\]{}"'`~.-]+\b[a-z][a-z0-9'-]{2,}\b)+/i.test(cleaned);
  }

  function stripSafeTokens(text) {
    return normalizeText(String(text || "").replace(PROTECTED_TOKEN_PATTERN, " "));
  }

  function protectText(text) {
    const tokens = [];
    let html = "";
    let lastIndex = 0;

    for (const match of String(text).matchAll(PROTECTED_TOKEN_PATTERN)) {
      html += escapeHtml(text.slice(lastIndex, match.index));
      tokens.push(match[0]);
      html += `<span translate="no" data-dt-token="${tokens.length - 1}">DT_TOKEN_${tokens.length - 1}</span>`;
      lastIndex = match.index + match[0].length;
    }

    html += escapeHtml(text.slice(lastIndex));

    return {
      text: html,
      restore: (value) => restoreText(value, tokens)
    };
  }

  function restoreText(text, tokens) {
    return String(text || "")
      .replace(/<span\b[^>]*\bdata-dt-token=["']?(\d+)["']?[^>]*>.*?<\/span>/gi, (_, index) => {
        return tokens[Number(index)] || "";
      })
      .replace(/\bDT_TOKEN_(\d+)\b/g, (_, index) => {
        return tokens[Number(index)] || "";
      })
      .replace(/<span\b[^>]*\btranslate=["']no["'][^>]*>(.*?)<\/span>/gi, (_, value) => {
        return decodeHtmlEntity(value);
      });
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function decodeHtmlEntity(value) {
    const textarea = global.document?.createElement?.("textarea");
    if (textarea) {
      textarea.innerHTML = value;
      return textarea.value;
    }

    return value
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;/g, "'")
      .replace(/&#(\d+);/g, (entity, code) => decodeCodePointEntity(entity, Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (entity, code) => decodeCodePointEntity(entity, parseInt(code, 16)));
  }

  function decodeCodePointEntity(entity, codePoint) {
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
      return entity;
    }

    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return entity;
    }
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    TranslationTextUtils: {
      canSkip,
      decodeHtmlEntity,
      protectText,
      sameMeaning
    }
  };
})(globalThis);
