(function initHeaderTranslator(global) {
  const {
    DiscordDomAdapter,
    Logger,
    TRANSLATION_RETRY_DELAY_MS,
    createTranslationSignature,
    createTranslationState,
    normalizeText,
    shouldTranslateText
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("headers");

  // Retry policy.
  const FAILED_RETRY_DELAY_MS = TRANSLATION_RETRY_DELAY_MS;

  const HEADER_MAX_TEXT_LENGTH = 180;

  class HeaderTranslator {
    constructor(getSettings, client) {
      this.getSettings = getSettings;
      this.client = client;
      this.state = createTranslationState();
      this.textOriginals = new WeakMap();
      this.textRendered = new WeakMap();
      this.renderedTargets = new Set();
      this.lastScanLogAt = 0;
    }

    scan(root = document) {
      const settings = this.getSettings();
      if (!settings.enabled || !settings.channelTranslate) {
        this.removeAllTranslations();
        return 0;
      }

      const targets = DiscordDomAdapter.findHeaderTargets(root)
        .filter((target) => this.isUsableTarget(target));
      const now = Date.now();
      if (targets.length && now - this.lastScanLogAt > 2000) {
        this.lastScanLogAt = now;
        logger.info("header scan found targets", { count: targets.length });
      }

      for (const target of targets) {
        this.translateTarget(target);
      }

      return targets.length;
    }

    async translateTarget(target) {
      const node = target.node;
      if (!node?.isConnected || !this.client.isAvailable?.()) {
        return;
      }

      const settings = this.getSettings();
      const originalText = this.getTargetText(target);
      if (!shouldTranslateText(originalText)) {
        this.clearTranslation(target);
        return;
      }

      const signature = createTranslationSignature(originalText, settings.yourLanguage);
      const cacheSignature = this.createCacheSignature(originalText, settings.yourLanguage);
      if (!this.state.canRequest(node, signature, FAILED_RETRY_DELAY_MS) ||
        !this.state.canStartSignature(cacheSignature, FAILED_RETRY_DELAY_MS)) {
        return;
      }

      const pendingToken = this.state.markPending(node, signature);
      const generation = this.state.getGeneration();

      try {
        const result = await this.getTranslationPayload(originalText, settings.yourLanguage, cacheSignature);

        if (!this.isCurrentRequest(target, originalText, settings.yourLanguage, signature, generation)) {
          return;
        }

        const translated = normalizeText(result.text || "");
        if (result.skipped || !translated || translated === originalText) {
          this.clearTranslation(target);
          this.state.markRendered(node, signature);
          return;
        }

        this.renderTranslation(target, originalText, translated);
        this.state.clearFailed(node);
        this.state.markRendered(node, signature);
      } catch (error) {
        this.state.markFailed(node, pendingToken);
        if (this.state.isPending(node, pendingToken)) {
          this.clearTranslation(target);
        }
        if (error?.name !== "ExtensionContextUnavailableError") {
          logger.error("header translation failed", {
            length: originalText.length,
            error
          });
        }
      } finally {
        this.state.clearPending(node, pendingToken);
      }
    }

    async getTranslationPayload(originalText, targetLang, cacheSignature) {
      const cached = this.state.getCachedSignature(cacheSignature);
      if (cached) {
        return { ...cached, cached: true };
      }

      const pending = this.state.getPendingSignature(cacheSignature);
      if (pending) {
        return pending;
      }

      const cacheGeneration = this.state.getGeneration();
      const promise = this.createTranslationPayload(originalText, targetLang)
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

    async createTranslationPayload(originalText, targetLang) {
      const result = await this.client.translate(originalText, targetLang, {
        from: "auto",
        cacheScope: "ui"
      });

      return {
        skipped: Boolean(result.skipped),
        text: normalizeText(result.text || ""),
        lang: result.lang || "",
        reason: result.reason || ""
      };
    }

    createCacheSignature(originalText, targetLang) {
      return createTranslationSignature(originalText, targetLang, {
        kind: "header"
      });
    }

    isUsableTarget(target) {
      const node = target.node;
      if (!node?.isConnected) {
        return false;
      }

      const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      if (!element || element.closest(".dt-translation, .dt-composer-panel")) {
        return false;
      }

      const text = this.getTargetText(target);
      if (!text || text.length > HEADER_MAX_TEXT_LENGTH || text.includes("\n")) {
        return false;
      }

      return shouldTranslateText(text);
    }

    isCurrentRequest(target, originalText, targetLang, signature, generation) {
      const node = target.node;
      if (generation !== this.state.getGeneration() || !node.isConnected || this.getTargetText(target) !== originalText) {
        return false;
      }

      const settings = this.getSettings();
      return Boolean(settings.enabled && settings.channelTranslate) &&
        settings.yourLanguage === targetLang &&
        createTranslationSignature(originalText, targetLang) === signature;
    }

    getTargetText(target) {
      if (target.type === "text") {
        return normalizeText(this.textOriginals.get(target.node) || target.node.nodeValue || "");
      }

      return normalizeText(target.node.dataset.dtHeaderOriginalText || target.node.textContent || "");
    }

    renderTranslation(target, originalText, translated) {
      const node = target.node;
      if (target.type === "text") {
        if (!this.textOriginals.has(node)) {
          this.textOriginals.set(node, node.nodeValue || "");
        }
        this.textRendered.set(node, translated);
        node.nodeValue = translated;
      } else {
        if (node.dataset.dtHeaderOriginalText === undefined) {
          node.dataset.dtHeaderOriginalText = node.textContent || "";
        }
        if (node.dataset.dtHeaderOriginalTitle === undefined) {
          node.dataset.dtHeaderOriginalTitle = node.getAttribute("title") || "";
        }
        node.textContent = translated;
        removeGeneratedTitle(node);
        node.dataset.dtHeaderRenderedText = translated;
        node.classList.add("dt-header-translated");
      }
      this.renderedTargets.add(node);
    }

    clearTranslation(target) {
      const node = target.node;
      if (target.type === "text") {
        const rendered = this.textRendered.get(node) || "";
        if (this.textOriginals.has(node) && (!rendered || node.nodeValue === rendered)) {
          node.nodeValue = this.textOriginals.get(node);
        }
        this.textOriginals.delete(node);
        this.textRendered.delete(node);
        this.renderedTargets.delete(node);
        return;
      }

      const renderedText = node.dataset.dtHeaderRenderedText || "";
      if (node.dataset.dtHeaderOriginalText !== undefined) {
        if (!renderedText || node.textContent === renderedText) {
          node.textContent = node.dataset.dtHeaderOriginalText;
        }
        delete node.dataset.dtHeaderOriginalText;
      }
      delete node.dataset.dtHeaderRenderedText;
      removeGeneratedTitle(node);
      if (node.dataset.dtHeaderOriginalTitle !== undefined) {
        const originalTitle = node.dataset.dtHeaderOriginalTitle;
        if (originalTitle) {
          node.setAttribute("title", originalTitle);
        } else {
          node.removeAttribute("title");
        }
        delete node.dataset.dtHeaderOriginalTitle;
      }
      node.classList.remove("dt-header-translated");
      this.renderedTargets.delete(node);
    }

    removeAllTranslations() {
      for (const node of [...this.renderedTargets]) {
        this.clearTranslation({
          type: node.nodeType === Node.TEXT_NODE ? "text" : "element",
          node
        });
      }
      for (const node of document.querySelectorAll(".dt-header-translated")) {
        this.clearTranslation({ type: "element", node });
      }
    }

    invalidate() {
      this.state.invalidate();
      this.removeAllTranslations();
      this.scan();
    }
  }

  function removeGeneratedTitle(node) {
    const value = node?.getAttribute?.("title") || "";
    if (value && (value.includes("\n") || value === node.dataset?.dtHeaderRenderedText)) {
      node.removeAttribute("title");
    }
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    HeaderTranslator
  };
})(globalThis);
