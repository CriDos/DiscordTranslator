(function initIncomingTranslator(global) {
  const {
    DEFAULT_SETTINGS,
    IncomingEmbedTranslator,
    Logger,
    TRANSLATION_RETRY_DELAY_MS,
    createIncomingInlineProtection,
    createIncomingTranslatedFragment,
    createTranslationSignature,
    createTranslationState,
    findMessageNodes,
    IncomingRichText,
    shouldTranslateText,
    translateIncomingInlineItems
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("incoming");
  const {
    RICH_ORIGINAL_HIDDEN_CLASS,
    RICH_ORIGINAL_TEXT_CLASS,
    canReplaceRichOriginalText,
    ensureRichOriginalTextWrappers,
    getNodeTranslationMount,
    getOrCreateRichReplacementMount,
    getRichReplacementMount,
    getRichTranslatableText,
    isRichMessageNode
  } = IncomingRichText;

  // Retry policy.
  const FAILED_RETRY_DELAY_MS = TRANSLATION_RETRY_DELAY_MS;

  class IncomingTranslator {
    constructor(getSettings, client) {
      this.getSettings = getSettings;
      this.client = client;
      this.state = createTranslationState();
      this.lastScanLogAt = 0;
      this.embed = new IncomingEmbedTranslator(client, logger);
    }

    scan(root = document) {
      const settings = this.getSettings();
      if (!settings.enabled) {
        this.removeAllTranslations();
        this.restoreHiddenOriginals();
        return 0;
      }

      const scope = root === document ? document.body || document.documentElement : root;
      const nodes = findMessageNodes(scope);
      const now = Date.now();
      if (nodes.length && now - this.lastScanLogAt > 2000) {
        this.lastScanLogAt = now;
        logger.info("scan found nodes", {
          count: nodes.length,
          root: root === document ? "document" : root.nodeName
        });
      }
      for (const node of nodes) {
        this.translateNode(node);
      }

      return nodes.length;
    }

    async translateNode(node) {
      if (!node?.isConnected || node.closest(".dt-translation")) {
        return;
      }

      if (!this.client.isAvailable?.()) {
        return;
      }

      const settings = this.getSettings();
      if (this.embed.isEmbedNode(node) && settings.bilingual) {
        this.embed.restoreOriginal(node);
      }

      const originalText = this.getOriginalText(node);
      if (!shouldTranslateText(originalText)) {
        this.clearNodeTranslation(node);
        return;
      }

      const targetLang = settings.yourLanguage;
      const signature = this.createSignature(originalText, targetLang, node, settings);
      if (this.state.isRendered(node, signature)) {
        this.syncMessageDisplay(node);
        return;
      }
      if (!this.state.canRequest(node, signature, FAILED_RETRY_DELAY_MS)) {
        return;
      }

      this.state.markPending(node, signature);
      const generation = this.state.getGeneration();
      logger.info("incoming translation requested", {
        targetLang,
        length: originalText.length
      });

      try {
        if (this.embed.isEmbedNode(node)) {
          await this.translateEmbedNode(node, originalText, targetLang, signature, generation, settings);
          return;
        }

        await this.translateTextNode(node, originalText, targetLang, signature, generation);
      } catch (error) {
        this.state.markFailed(node, signature);
        this.setOriginalHidden(node, false);
        if (error?.name === "ExtensionContextUnavailableError") {
          return;
        }
        logger.error("incoming translation failed", {
          targetLang,
          length: originalText.length,
          error
        });
      } finally {
        this.state.clearPending(node, signature);
      }
    }

    async translateEmbedNode(node, originalText, targetLang, signature, generation, settings) {
      const sectionTranslations = await this.embed.translateSections(node, targetLang);
      if (!this.isCurrentRequest(node, originalText, targetLang, signature, generation)) {
        logger.debug("incoming translation discarded", {
          reason: "stale-embed-text-or-settings",
          targetLang,
          length: originalText.length
        });
        return;
      }

      if (!sectionTranslations.length) {
        this.clearNodeTranslation(node);
        this.state.markRendered(node, signature);
        return;
      }

      if (settings.bilingual) {
        const mount = this.getMount(node);
        if (!mount) {
          return;
        }
        this.embed.renderExternal(node, mount, sectionTranslations, settings);
        logger.info("incoming embed translation rendered", {
          targetLang,
          sectionCount: sectionTranslations.length
        });
      } else {
        this.embed.renderInPlace(node, sectionTranslations, getNodeTranslationMount);
        logger.info("incoming embed translation rendered in place", {
          targetLang,
          sectionCount: sectionTranslations.length
        });
      }

      this.state.clearFailed(node);
      this.state.markRendered(node, signature);
    }

    async translateTextNode(node, originalText, targetLang, signature, generation) {
      const inlineProtection = createIncomingInlineProtection(node, originalText);
      const result = await this.client.translate(inlineProtection.text, targetLang, {
        from: "auto"
      });
      if (!this.isCurrentRequest(node, originalText, targetLang, signature, generation)) {
        logger.debug("incoming translation discarded", {
          reason: "stale-node-text-or-settings",
          targetLang,
          length: originalText.length
        });
        return;
      }

      const translated = result.text;
      if (result.skipped || !translated || translated === originalText) {
        logger.info("incoming translation skipped", {
          targetLang,
          lang: result.lang,
          reason: result.reason || "same-or-empty"
        });
        this.clearNodeTranslation(node);
        this.setOriginalHidden(node, false);
        this.state.markRendered(node, signature);
        return;
      }

      const mount = this.getMount(node);
      if (!mount) {
        return;
      }

      await translateIncomingInlineItems(inlineProtection.items, targetLang, this.client, logger);
      this.renderTranslation(node, mount, translated, inlineProtection.items);
      this.state.clearFailed(node);
      logger.info("incoming translation rendered", {
        targetLang,
        lang: result.lang,
        translatedLength: String(translated || "").length
      });
      this.state.markRendered(node, signature);
    }

    isCurrentRequest(node, originalText, targetLang, signature, generation) {
      if (generation !== this.state.getGeneration() || !node.isConnected || this.getOriginalText(node) !== originalText) {
        return false;
      }

      const settings = this.getSettings();
      return Boolean(settings.enabled) &&
        settings.yourLanguage === targetLang &&
        this.createSignature(originalText, targetLang, node, settings) === signature;
    }

    createSignature(text, targetLang, node = null, settings = this.getSettings()) {
      return createTranslationSignature(text, targetLang, {
        embedMode: this.embed.isEmbedNode(node) ? (settings.bilingual ? "external" : "in-place") : "none"
      });
    }

    getMount(node) {
      if (this.isReferenceNode(node)) {
        return this.getReferenceMount(node);
      }

      const parent = node.parentElement;
      if (!parent) {
        return null;
      }

      let mount = getNodeTranslationMount(node);
      if (!mount) {
        mount = document.createElement(this.isInlineTranslation(node) ? "span" : "div");
        mount.className = "dt-translation";
        parent.insertBefore(mount, node.nextSibling);
      }
      mount.dataset.kind = this.getTranslationKind(node);

      return mount;
    }

    getReferenceMount(node) {
      this.ensureReferenceOriginalWrapper(node);

      let mount = node.querySelector(":scope > .dt-translation");
      if (!mount) {
        mount = document.createElement("span");
        mount.className = "dt-translation";
        node.appendChild(mount);
      }
      mount.dataset.kind = "reference";

      return mount;
    }

    ensureReferenceOriginalWrapper(node) {
      if (node.querySelector(":scope > .dt-reference-original")) {
        return;
      }

      const original = document.createElement("span");
      original.className = "dt-reference-original";
      while (node.firstChild) {
        original.appendChild(node.firstChild);
      }
      node.appendChild(original);
    }

    renderTranslation(originalNode, mount, translated, preservedItems = null) {
      const settings = this.getSettings();
      const isReference = this.isReferenceNode(originalNode);
      const keepOriginal = this.shouldKeepOriginalVisible(originalNode);
      if (!isReference && this.shouldRenderRichTextReplacement(originalNode, settings)) {
        this.renderRichTextReplacement(originalNode, mount, translated, preservedItems);
        return;
      }
      if (!isReference && !this.embed.isEmbedNode(originalNode) && isRichMessageNode(originalNode)) {
        getRichReplacementMount(originalNode)?.remove();
        this.setRichOriginalTextHidden(originalNode, false);
      }

      mount.replaceChildren();
      mount.dataset.bilingual = isReference ? "false" : String(Boolean(settings.bilingual));
      mount.dataset.keepOriginal = String(keepOriginal);
      if (isReference) {
        delete mount.dataset.style;
      } else {
        mount.dataset.style = this.getMessageStyle();
      }
      mount.dataset.translated = "true";

      mount.appendChild(createIncomingTranslatedFragment(originalNode, translated, preservedItems));
      if (isReference) {
        originalNode.classList.add("dt-reference-translated");
        this.setOriginalHidden(originalNode, false);
      } else {
        this.setRichOriginalTextHidden(originalNode, !settings.bilingual && keepOriginal);
        this.setOriginalHidden(originalNode, !settings.bilingual && !keepOriginal);
      }
    }

    getTranslationKind(node) {
      if (this.isReferenceNode(node)) {
        return "reference";
      }

      return "message";
    }

    isReferenceNode(node) {
      return Boolean(node.closest?.("[class*='repliedMessage'], [class*='messageReference'], [class*='replyLink']"));
    }

    isInlineTranslation(node) {
      return this.getTranslationKind(node) !== "message";
    }

    getMessageStyle() {
      return this.getSettings().messageStyle || DEFAULT_SETTINGS.messageStyle;
    }

    getOriginalText(node) {
      if (!this.embed.isEmbedNode(node) && isRichMessageNode(node)) {
        return getRichTranslatableText(node);
      }

      return this.embed.getOriginalText(node);
    }

    shouldKeepOriginalVisible(node) {
      return this.embed.isEmbedNode(node) || isRichMessageNode(node);
    }

    shouldRenderRichTextReplacement(node, settings) {
      return !settings.bilingual &&
        !this.embed.isEmbedNode(node) &&
        isRichMessageNode(node) &&
        canReplaceRichOriginalText(node);
    }

    renderRichTextReplacement(originalNode, externalMount, translated, preservedItems = null) {
      ensureRichOriginalTextWrappers(originalNode);
      externalMount.remove();

      const mount = getOrCreateRichReplacementMount(originalNode);
      mount.replaceChildren(createIncomingTranslatedFragment(originalNode, translated, preservedItems));
      mount.dataset.kind = "message";
      mount.dataset.bilingual = "false";
      mount.dataset.keepOriginal = "true";
      mount.dataset.style = this.getMessageStyle();
      mount.dataset.translated = "true";
      mount.dataset.richReplacement = "true";

      this.setRichOriginalTextHidden(originalNode, true);
      this.setOriginalHidden(originalNode, false);
    }

    syncMessageDisplay(node) {
      if (this.isReferenceNode(node)) {
        this.setOriginalHidden(node, false);
        return;
      }

      let mount = getNodeTranslationMount(node);
      const settings = this.getSettings();
      const keepOriginal = this.shouldKeepOriginalVisible(node);
      if (this.embed.isEmbedNode(node)) {
        if (settings.bilingual) {
          this.embed.restoreOriginal(node);
        } else {
          mount?.remove();
          mount = null;
        }
      }
      if (mount) {
        mount.dataset.bilingual = String(Boolean(settings.bilingual));
        mount.dataset.keepOriginal = String(keepOriginal);
        mount.dataset.style = this.getPersistentTranslationStyle(node, settings);
      }
      this.setRichOriginalTextHidden(node, Boolean(mount) && !settings.bilingual && keepOriginal);
      this.setOriginalHidden(node, Boolean(mount) && !settings.bilingual && !keepOriginal);
    }

    getPersistentTranslationStyle(node, settings) {
      if (this.embed.isEmbedNode(node) && settings.bilingual) {
        return "embed";
      }
      return this.getMessageStyle();
    }

    syncMessageDisplayAll() {
      for (const node of findMessageNodes(document.body || document.documentElement)) {
        this.syncMessageDisplay(node);
      }
      this.scan();
    }

    setOriginalHidden(node, hidden) {
      node.classList.toggle("dt-original-hidden", hidden);
    }

    setRichOriginalTextHidden(node, hidden) {
      if (this.embed.isEmbedNode(node) || !isRichMessageNode(node)) {
        return;
      }

      ensureRichOriginalTextWrappers(node);
      for (const wrapper of node.querySelectorAll(`:scope > .${RICH_ORIGINAL_TEXT_CLASS}`)) {
        wrapper.classList.toggle(RICH_ORIGINAL_HIDDEN_CLASS, hidden);
      }
    }

    clearNodeTranslation(node) {
      if (this.isReferenceNode(node)) {
        this.restoreReferenceOriginal(node);
        this.state.clearRendered(node);
        return;
      }

      const mount = getNodeTranslationMount(node);
      mount?.remove();
      this.embed.restoreOriginal(node);
      this.setRichOriginalTextHidden(node, false);
      this.setOriginalHidden(node, false);
      this.state.clearRendered(node);
    }

    restoreHiddenOriginals() {
      for (const node of document.querySelectorAll(".dt-original-hidden")) {
        node.classList.remove("dt-original-hidden");
      }
      for (const node of document.querySelectorAll(`.${RICH_ORIGINAL_HIDDEN_CLASS}`)) {
        node.classList.remove(RICH_ORIGINAL_HIDDEN_CLASS);
      }
      for (const node of document.querySelectorAll(".dt-reference-translated")) {
        this.restoreReferenceOriginal(node);
      }
      for (const node of document.querySelectorAll("[data-dt-embed-translated='true']")) {
        this.embed.restoreOriginal(node);
      }
    }

    restoreReferenceOriginal(node) {
      const original = node.querySelector(":scope > .dt-reference-original");
      if (original) {
        while (original.firstChild) {
          node.insertBefore(original.firstChild, original);
        }
        original.remove();
      }

      for (const mount of node.querySelectorAll(":scope > .dt-translation")) {
        mount.remove();
      }
      node.classList.remove("dt-reference-translated", "dt-original-hidden");
    }

    removeAllTranslations() {
      for (const node of document.querySelectorAll(".dt-translation")) {
        node.remove();
      }
    }

    invalidate() {
      this.state.invalidate();
      logger.info("incoming translations invalidated");
      this.removeAllTranslations();
      this.restoreHiddenOriginals();
      this.scan();
    }
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    IncomingTranslator
  };
})(globalThis);
