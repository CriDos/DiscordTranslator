importScripts("../shared/languages.js", "../shared/settings.js", "../shared/logger.js", "translation-text-utils.js", "translation-service.js");

const { Logger, SettingsStore, TranslationService, i18nMessage } = globalThis.DiscordTranslator;
const logger = Logger.createLogger("background");

// Runtime services.
const manifest = chrome.runtime.getManifest();
const settingsStore = new SettingsStore(chrome.storage.sync);
const translationService = new TranslationService();

// Content script sender allowlist.
const ALLOWED_DISCORD_HOSTS = Object.freeze(["discord.com", "ptb.discord.com", "canary.discord.com"]);
const ALLOWED_DISCORD_PATH_PREFIX = "/channels/";

logger.info("app initialized", {
  name: manifest.name,
  version: manifest.version,
  context: "background"
});

chrome.runtime.onInstalled.addListener(() => {
  settingsStore
    .ensureDefaults()
    .then((settings) => {
      logger.info("defaults ensured", {
        enabled: settings.enabled,
        yourLanguage: settings.yourLanguage,
        contactLanguage: settings.contactLanguage
      });
    })
    .catch((error) => {
      logger.error("defaults failed", { error });
    });
});

settingsStore
  .load()
  .then((settings) => {
    Logger.configure({ debugEnabled: settings.debugLogging });
    logger.info("background logging configured", { debugLogging: settings.debugLogging });
  })
  .catch((error) => {
    logger.error("background logging configuration failed", { error });
  });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes.debugLogging) {
    return;
  }

  Logger.configure({ debugEnabled: Boolean(changes.debugLogging.newValue) });
  logger.info("background logging changed", { debugLogging: Boolean(changes.debugLogging.newValue) });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.name !== "Translate") {
    return false;
  }

  if (!isAllowedSender(sender)) {
    logger.warn("translate message rejected", { reason: "unexpected-sender" });
    sendResponse({
      ok: false,
      error: i18nMessage(
        "discordOnlyError",
        null,
        "Translation is only available on Discord pages"
      )
    });
    return false;
  }

  if (typeof message.text !== "string") {
    sendResponse({
      ok: false,
      error: "Invalid translation request"
    });
    return false;
  }

  logger.info("translate message received", {
    senderOrigin: getSenderOrigin(sender),
    to: message.to || message.targetLang || "",
    from: message.from || "auto",
    cacheScope: message.cacheScope || "",
    length: String(message.text || "").length
  });

  translationService
    .translate(message)
    .then((response) => {
      logger.info("translate message resolved", {
        ok: response.ok,
        lang: response.lang,
        skipped: Boolean(response.skipped),
        cached: Boolean(response.cached),
        cacheScope: message.cacheScope || "",
        translatedLength: String(response.text || "").length
      });
      sendResponse(response);
    })
    .catch((error) => {
      logger.error("translate message failed", {
        to: message.to || message.targetLang || "",
        length: String(message.text || "").length,
        error
      });
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      });
    });

  return true;
});

function isAllowedSender(sender) {
  const url = parseSenderUrl(sender);
  return Boolean(url) &&
    url.protocol === "https:" &&
    ALLOWED_DISCORD_HOSTS.includes(url.hostname) &&
    url.pathname.startsWith(ALLOWED_DISCORD_PATH_PREFIX);
}

function getSenderOrigin(sender) {
  return parseSenderUrl(sender)?.origin || "";
}

function parseSenderUrl(sender) {
  const url = sender?.url || sender?.tab?.url || "";
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
