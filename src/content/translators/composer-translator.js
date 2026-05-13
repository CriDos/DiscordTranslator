(function initComposerTranslator(global) {
  const {
    COMPOSER_SELECTOR,
    Logger,
    TRANSLATION_RETRY_DELAY_MS,
    createTranslationSignature,
    createTranslationState,
    findComposerContainer,
    getComposerText,
    i18nMessage,
    normalizeText,
    shouldTranslateText
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("composer");

  // Retry policy.
  const FAILED_RETRY_DELAY_MS = TRANSLATION_RETRY_DELAY_MS;

  // DOM install fallback.
  const COMPOSER_INSTALL_FALLBACK_INTERVAL_MS = 5000;

  // Placeholder parsing.
  const PLACEHOLDER_QUOTE_PATTERN = /^([\s\S]*?["“«])([\s\S]+?)(["”»][\s\S]*)$/;
  const PLACEHOLDER_TARGET_PATTERN = /^([\s\S]*?(?:#|@)\s*)([\s\S]+?)$/;

  class ComposerTranslator {
    constructor(getSettings, client) {
      this.getSettings = getSettings;
      this.client = client;
      this.placeholderState = createTranslationState();
    }

    start() {
      this.interval = window.setInterval(() => this.installAll(), COMPOSER_INSTALL_FALLBACK_INTERVAL_MS);
      this.installAll();
      logger.info("composer translator started");
    }

    stop() {
      window.clearInterval(this.interval);
      this.interval = 0;
    }

    installAll() {
      for (const composer of document.querySelectorAll(COMPOSER_SELECTOR)) {
        this.install(composer);
        this.translatePlaceholder(composer);
      }
    }

    install(composer) {
      const container = findComposerContainer(composer);
      const mount = findComposerActionBar(container);
      if (!container || !mount || mount.querySelector(":scope > .dt-composer-panel")) {
        return;
      }

      for (const stalePanel of container.querySelectorAll(":scope > .dt-composer-panel")) {
        stalePanel.remove();
      }
      mount.insertBefore(this.createPanel(container, composer), mount.firstChild);
      logger.info("composer panel installed");
    }

    createPanel(container, initialComposer) {
      const panel = document.createElement("div");
      panel.className = "dt-composer-panel";

      const button = document.createElement("button");
      const label = i18nMessage("translateButtonTitle", null, "Translate");
      button.type = "button";
      button.className = "dt-composer-button";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.textContent = "T";
      button.addEventListener("click", () => {
        this.translateComposer(this.resolveComposer(container, initialComposer), button);
      });

      panel.appendChild(button);
      return panel;
    }

    resolveComposer(container, fallback) {
      const composer = container.querySelector(COMPOSER_SELECTOR);
      return composer?.isConnected ? composer : fallback;
    }

    async translatePlaceholder(composer) {
      if (!composer?.isConnected || !this.getSettings().enabled) {
        return;
      }

      syncRenderedPlaceholder(composer);
      if (!this.client.isAvailable?.()) {
        return;
      }

      const originalLabel = getOriginalPlaceholder(composer);
      const placeholder = parsePlaceholder(originalLabel);
      if (!placeholder || !shouldTranslateText(placeholder.title)) {
        return;
      }

      const settings = this.getSettings();
      const signature = createTranslationSignature(placeholder.title, settings.yourLanguage);
      if (!this.placeholderState.canRequest(composer, signature, FAILED_RETRY_DELAY_MS)) {
        return;
      }

      const pendingToken = this.placeholderState.markPending(composer, signature);
      const generation = this.placeholderState.getGeneration();

      try {
        const result = await this.client.translate(placeholder.title, settings.yourLanguage, {
          from: "auto",
          cacheScope: "ui"
        });
        if (generation !== this.placeholderState.getGeneration() ||
          !composer.isConnected ||
          getOriginalPlaceholder(composer) !== originalLabel ||
          this.getSettings().yourLanguage !== settings.yourLanguage) {
          return;
        }

        const translated = normalizeText(result.text || "");
        if (result.skipped || !translated || translated === placeholder.title) {
          this.placeholderState.markRendered(composer, signature);
          return;
        }

        const translatedLabel = `${placeholder.prefix}${translated}${placeholder.suffix}`;
        renderPlaceholder(composer, originalLabel, translatedLabel);
        this.placeholderState.clearFailed(composer);
        this.placeholderState.markRendered(composer, signature);
      } catch (error) {
        this.placeholderState.markFailed(composer, pendingToken);
        if (error?.name !== "ExtensionContextUnavailableError") {
          logger.warn("composer placeholder translation failed", { error });
        }
      } finally {
        this.placeholderState.clearPending(composer, pendingToken);
      }
    }

    async translateComposer(composer, button = null) {
      if (!this.getSettings().enabled) {
        this.flashButton(button, "off");
        logger.info("composer translation skipped", { reason: "disabled" });
        return;
      }

      if (!this.client.isAvailable?.()) {
        this.flashButton(button, "!");
        logger.warn("composer translation skipped", { reason: "runtime-unavailable" });
        return;
      }

      const activeComposer = composer?.isConnected ? composer : document.querySelector(COMPOSER_SELECTOR);
      if (!activeComposer) {
        this.flashButton(button, "!");
        logger.warn("composer translate requested without composer");
        return;
      }

      if (hasStructuredComposerContent(activeComposer)) {
        this.flashButton(button, "!");
        logger.warn("composer translation skipped", { reason: "structured-content" });
        return;
      }

      const original = getComposerText(activeComposer);
      const snapshot = getComposerSnapshot(activeComposer);
      if (!shouldTranslateText(original)) {
        this.flashButton(button, "-");
        return;
      }
      const settings = { ...this.getSettings() };

      if (button) {
        button.disabled = true;
      }

      try {
        logger.info("composer translation requested", {
          to: settings.contactLanguage,
          length: original.length
        });
        const result = await this.client.translate(original, settings.contactLanguage, {
          cacheScope: "composer"
        });
        const translated = normalizeText(result.text || "");
        if (!translated || translated === original) {
          return;
        }

        const currentSettings = this.getSettings();
        if (!currentSettings.enabled || currentSettings.contactLanguage !== settings.contactLanguage) {
          logger.warn("composer replacement skipped", { reason: "stale-settings" });
          return;
        }

        if (!activeComposer.isConnected || getComposerSnapshot(activeComposer) !== snapshot) {
          logger.warn("composer replacement skipped", { reason: "stale-composer" });
          return;
        }

        if (!this.setComposerText(activeComposer, translated)) {
          this.flashButton(button, "!");
          return;
        }
        logger.info("composer text replaced", {
          translatedLength: translated.length
        });
      } catch (error) {
        logger.error("composer translation failed", {
          to: settings?.contactLanguage || "",
          length: original.length,
          error
        });
      } finally {
        if (button) {
          button.disabled = false;
        }
      }
    }

    setComposerText(composer, text) {
      composer.focus();

      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);

      const inserted = document.execCommand("insertText", false, text);

      if (!inserted || getComposerText(composer) !== normalizeText(text)) {
        logger.warn("composer replacement verification failed", {
          inserted,
          expectedLength: String(text || "").length,
          actualLength: getComposerText(composer).length
        });
        return false;
      }

      return true;
    }

    flashButton(button, text) {
      if (!button) {
        return;
      }

      const original = button.textContent;
      button.textContent = text;
      window.setTimeout(() => {
        if (button.isConnected) {
          button.textContent = original;
        }
      }, 900);
    }
  }

  function hasStructuredComposerContent(composer) {
    return Boolean(composer.querySelector("[contenteditable='false'], a[href], [data-slate-void='true']"));
  }

  function findComposerActionBar(container) {
    return container?.querySelector("[class*='buttons']") || null;
  }

  function getComposerSnapshot(composer) {
    const clone = composer.cloneNode(true);
    for (const decoration of clone.querySelectorAll("[data-slate-placeholder], [contenteditable='false']")) {
      decoration.remove();
    }
    return clone.textContent || "";
  }

  function getOriginalPlaceholder(composer) {
    const current = composer.getAttribute("aria-label") || "";
    const rendered = composer.dataset.dtComposerTranslatedPlaceholder || "";
    if (composer.dataset.dtComposerOriginalPlaceholder === undefined ||
      (current && current !== rendered && current !== composer.dataset.dtComposerOriginalPlaceholder)) {
      composer.dataset.dtComposerOriginalPlaceholder = current;
      delete composer.dataset.dtComposerTranslatedPlaceholder;
    }

    return composer.dataset.dtComposerOriginalPlaceholder;
  }

  function renderPlaceholder(composer, originalLabel, translatedLabel) {
    composer.dataset.dtComposerOriginalPlaceholder = originalLabel;
    composer.dataset.dtComposerTranslatedPlaceholder = translatedLabel;
    composer.setAttribute("aria-label", translatedLabel);
    syncPlaceholderTextNode(composer, originalLabel, translatedLabel);
  }

  function syncRenderedPlaceholder(composer) {
    const originalLabel = composer.dataset.dtComposerOriginalPlaceholder || "";
    const translatedLabel = composer.dataset.dtComposerTranslatedPlaceholder || "";
    if (!originalLabel || !translatedLabel) {
      return;
    }

    if (composer.getAttribute("aria-label") === originalLabel) {
      composer.setAttribute("aria-label", translatedLabel);
    }
    syncPlaceholderTextNode(composer, originalLabel, translatedLabel);
  }

  function syncPlaceholderTextNode(composer, originalLabel, translatedLabel) {
    const placeholder = findVisiblePlaceholder(composer, originalLabel, translatedLabel);
    if (!placeholder) {
      return;
    }

    if (placeholder.dataset.dtComposerOriginalPlaceholder === undefined) {
      placeholder.dataset.dtComposerOriginalPlaceholder = placeholder.textContent || "";
    }
    placeholder.dataset.dtComposerTranslatedPlaceholder = translatedLabel;
    placeholder.textContent = translatedLabel;
  }

  function findVisiblePlaceholder(composer, originalLabel, translatedLabel) {
    const container = composer.closest("[class*='textArea'], [class*='slateContainer']") ||
      composer.parentElement;
    if (!container) {
      return null;
    }

    const candidates = [
      ...container.querySelectorAll("[class*='placeholder'], [data-slate-placeholder]")
    ].filter((node) => node !== composer && node.isConnected);

    return candidates.find((node) => {
      const text = normalizeText(node.textContent || "");
      return text === originalLabel ||
        text === translatedLabel ||
        text === node.dataset.dtComposerOriginalPlaceholder ||
        text === node.dataset.dtComposerTranslatedPlaceholder;
    }) || candidates.find((node) => {
      const text = normalizeText(node.textContent || "");
      return text && !text.includes("\n") && text.length <= 140;
    }) || null;
  }

  function parsePlaceholder(value) {
    const label = String(value || "").trim();
    const quoted = label.match(PLACEHOLDER_QUOTE_PATTERN);
    if (quoted) {
      return {
        prefix: quoted[1],
        title: normalizeText(quoted[2]),
        suffix: quoted[3]
      };
    }

    const target = label.match(PLACEHOLDER_TARGET_PATTERN);
    if (!target) {
      return null;
    }

    return {
      prefix: target[1],
      title: normalizeText(target[2]),
      suffix: ""
    };
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    ComposerTranslator
  };
})(globalThis);
