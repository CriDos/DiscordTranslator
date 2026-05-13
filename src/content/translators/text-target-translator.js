(function initTextTargetTranslator(global) {
  const {
    TRANSLATION_RETRY_DELAY_MS,
    createTranslationSignature,
    createTranslationState,
    isExtensionContextUnavailableError,
    normalizeText,
    shouldTranslateText
  } = global.DiscordTranslator;

  class TextTargetTranslator {
    constructor(options) {
      this.options = options;
      this.getSettings = options.getSettings;
      this.client = options.client;
      this.logger = options.logger;
      this.state = createTranslationState();
      this.lastScanLogAt = 0;
      this.retryDelayMs = options.retryDelayMs || TRANSLATION_RETRY_DELAY_MS;
    }

    scan(root = document) {
      const settings = this.getSettings();
      if (!this.options.isEnabled(settings)) {
        this.removeAllTranslations();
        return 0;
      }

      const targets = this.options.findTargets(root)
        .filter((target) => this.isUsableTarget(target));
      const now = Date.now();
      if (targets.length && now - this.lastScanLogAt > 2000) {
        this.lastScanLogAt = now;
        this.logger.info(this.options.scanLogMessage, { count: targets.length });
      }

      for (const target of targets) {
        this.translateTarget(target);
      }

      return targets.length;
    }

    async translateTarget(target) {
      const node = this.options.getStateNode(target);
      if (!node?.isConnected || !this.client.isAvailable?.()) {
        return;
      }

      const settings = this.getSettings();
      this.options.beforeTranslate?.(target);
      const originalText = this.options.getText(target);
      const requestText = this.options.getRequestText?.(target, originalText) || originalText;
      const validationText = this.options.getValidationText?.(target, originalText, requestText) || requestText;
      if (!shouldTranslateText(validationText)) {
        this.options.clearTranslation(target);
        return;
      }

      const targetLang = this.options.getTargetLang?.(settings) || settings.yourLanguage;
      const signature = createTranslationSignature(originalText, targetLang);
      const cacheSignature = this.createCacheSignature(originalText, requestText, targetLang);
      if (!this.state.canRequest(node, signature, this.retryDelayMs) ||
        !this.state.canStartSignature(cacheSignature, this.retryDelayMs)) {
        return;
      }

      const pendingToken = this.state.markPending(node, signature);
      const generation = this.state.getGeneration();
      this.options.onPending?.(target);

      try {
        const result = await this.getTranslationPayload(requestText, targetLang, cacheSignature);

        if (!this.isCurrentRequest(target, originalText, targetLang, signature, generation)) {
          this.options.onStale?.(target, node, pendingToken, this.state);
          return;
        }

        const translated = normalizeText(result.text || "");
        if (result.skipped || !translated || translated === requestText) {
          this.options.clearTranslation(target);
          this.state.markRendered(node, signature);
          return;
        }

        const renderedText = this.options.formatTranslatedText?.(target, originalText, translated, requestText) || translated;
        if (this.options.renderTranslation(target, originalText, renderedText) === false) {
          return;
        }
        this.state.clearFailed(node);
        this.state.markRendered(node, signature);
      } catch (error) {
        this.state.markFailed(node, pendingToken);
        if (this.state.isPending(node, pendingToken)) {
          this.options.clearTranslation(target);
        }
        if (!isExtensionContextUnavailableError(error)) {
          this.logger[this.options.errorLevel || "error"](this.options.errorLogMessage, {
            length: originalText.length,
            error
          });
        }
      } finally {
        this.state.clearPending(node, pendingToken);
      }
    }

    async getTranslationPayload(requestText, targetLang, cacheSignature) {
      const cached = this.state.getCachedSignature(cacheSignature);
      if (cached) {
        return { ...cached, cached: true };
      }

      const pending = this.state.getPendingSignature(cacheSignature);
      if (pending) {
        return pending;
      }

      const cacheGeneration = this.state.getGeneration();
      const promise = this.createTranslationPayload(requestText, targetLang)
        .then((payload) => {
          if (this.state.getGeneration() === cacheGeneration) {
            this.state.setCachedSignature(cacheSignature, payload);
            this.state.clearSignatureFailed(cacheSignature);
          }
          return payload;
        })
        .catch((error) => {
          if (this.state.getGeneration() === cacheGeneration) {
            this.state.markSignatureFailed(cacheSignature);
          }
          throw error;
        })
        .finally(() => {
          this.state.clearPendingSignature(cacheSignature, promise);
        });
      this.state.setPendingSignature(cacheSignature, promise);
      return promise;
    }

    async createTranslationPayload(requestText, targetLang) {
      const result = await this.client.translate(requestText, targetLang, {
        from: "auto",
        cacheScope: this.options.cacheScope || "ui"
      });

      return {
        skipped: Boolean(result.skipped),
        text: normalizeText(result.text || ""),
        lang: result.lang || "",
        reason: result.reason || ""
      };
    }

    createCacheSignature(originalText, requestText, targetLang) {
      return this.options.createCacheSignature?.(originalText, requestText, targetLang) ||
        createTranslationSignature(requestText, targetLang, {
          from: "auto"
        });
    }

    isUsableTarget(target) {
      const node = this.options.getStateNode(target);
      if (!node?.isConnected || node.closest?.(".dt-translation, .dt-composer-panel")) {
        return false;
      }

      return this.options.isUsableTarget ? this.options.isUsableTarget(target) : true;
    }

    isCurrentRequest(target, originalText, targetLang, signature, generation) {
      const node = this.options.getStateNode(target);
      if (generation !== this.state.getGeneration() ||
        !node.isConnected ||
        this.options.getText(target) !== originalText) {
        return false;
      }

      const settings = this.getSettings();
      return Boolean(this.options.isEnabled(settings)) &&
        (this.options.getTargetLang?.(settings) || settings.yourLanguage) === targetLang &&
        createTranslationSignature(originalText, targetLang) === signature;
    }

    removeAllTranslations() {
      for (const target of document.querySelectorAll(this.options.renderedSelector)) {
        this.options.clearTranslation(target);
      }
    }

    invalidate() {
      this.state.invalidate();
      this.removeAllTranslations();
      this.scan();
    }
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    TextTargetTranslator
  };
})(globalThis);
