(function initTranslatorClient(global) {
  const logger = global.DiscordTranslator.Logger.createLogger("content-client");
  const { i18nMessage } = global.DiscordTranslator;

  // Fatal runtime errors require replacing the content app instance.
  const FATAL_RUNTIME_UNAVAILABLE_PATTERN = /Extension context invalidated|Cannot read properties of undefined.*sendMessage/i;

  class TranslatorClient {
    constructor(options = {}) {
      this.onUnavailable = options.onUnavailable || null;
      this.unavailableReason = "";
      this.unavailableLogged = false;
    }

    isAvailable() {
      return !this.unavailableReason && Boolean(global.chrome?.runtime?.sendMessage);
    }

    async translate(text, to, options = {}) {
      if (!this.isAvailable()) {
        throw this.createUnavailableError();
      }

      const cacheScope = options.cacheScope || "messages";
      logger.info("runtime translate sent", {
        to,
        from: options.from || "auto",
        cacheScope,
        length: String(text || "").length
      });
      let response;
      try {
        response = await global.chrome.runtime.sendMessage({
          name: "Translate",
          text,
          to,
          from: options.from || "auto",
          cacheScope
        });
      } catch (error) {
        if (isFatalRuntimeUnavailableError(error)) {
          throw this.markUnavailable(error);
        }
        throw error;
      }

      if (!response?.ok) {
        logger.error("runtime translate rejected", {
          to,
          length: String(text || "").length,
          error: response?.error || i18nMessage("translationFailedStatus", null, "Translation failed")
        });
        throw new Error(response?.error || i18nMessage("translationFailedStatus", null, "Translation failed"));
      }

      logger.info("runtime translate received", {
        to,
        lang: response.lang,
        skipped: Boolean(response.skipped),
        cached: Boolean(response.cached),
        cacheScope,
        translatedLength: String(response.text || "").length
      });
      return response;
    }

    markUnavailable(error) {
      this.unavailableReason = error instanceof Error ? error.message : String(error);
      if (!this.unavailableLogged) {
        this.unavailableLogged = true;
        logger.warn("runtime unavailable", { error });
      }
      this.onUnavailable?.(this.unavailableReason);
      return this.createUnavailableError();
    }

    createUnavailableError() {
      const error = new Error("Extension context is unavailable. Refresh the Discord tab.");
      error.name = "ExtensionContextUnavailableError";
      return error;
    }
  }

  function isFatalRuntimeUnavailableError(error) {
    const message = error instanceof Error ? error.message : String(error);
    return FATAL_RUNTIME_UNAVAILABLE_PATTERN.test(message);
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    TranslatorClient
  };
})(globalThis);
