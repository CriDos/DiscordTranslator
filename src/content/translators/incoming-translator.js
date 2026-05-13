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
  const FAR_MESSAGE_REQUEST_LIMIT = 6;
  const NEAR_MESSAGE_REQUEST_LIMIT = 18;
  const MAX_ACTIVE_MESSAGE_REQUESTS = 24;
  const NEAR_VIEWPORT_MARGIN_RATIO = 1.5;
  const DEFERRED_SCAN_DELAY_MS = 300;

  class IncomingTranslator {
    constructor(getSettings, client) {
      this.getSettings = getSettings;
      this.client = client;
      this.state = createTranslationState();
      this.lastScanLogAt = 0;
      this.deferredScanTimer = 0;
      this.activeTranslationRequests = 0;
      this.embed = new IncomingEmbedTranslator(client, logger);
    }

    scan(root = document) {
      const settings = this.getSettings();
      if (!settings.enabled) {
        this.clearDeferredScan();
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
      const { requests, deferred } = this.createTranslationRequests(sortMessageNodesForTranslation(nodes), root);
      if (deferred) {
        this.scheduleDeferredScan();
      }

      for (const request of requests) {
        this.translateRequest(request);
      }

      return nodes.length;
    }

    createTranslationRequests(nodes, root) {
      const requests = [];
      let nearRequests = 0;
      let farRequests = 0;
      let deferred = false;
      const activeBudget = Math.max(0, MAX_ACTIVE_MESSAGE_REQUESTS - this.activeTranslationRequests);
      let backendRequests = 0;
      const plannedBackendSignatures = new Set();

      for (const node of nodes) {
        const request = this.createTranslationRequest(node);
        if (!request) {
          continue;
        }
        if (request.cacheSignature && request.backendCost > 0 && plannedBackendSignatures.has(request.cacheSignature)) {
          request.backendCost = 0;
        }

        const nearViewport = isNearViewport(node);
        const budgeted = request.backendCost > 0;
        if (budgeted &&
          (backendRequests >= activeBudget ||
            (nearViewport && nearRequests >= NEAR_MESSAGE_REQUEST_LIMIT) ||
            (!nearViewport && farRequests >= FAR_MESSAGE_REQUEST_LIMIT))) {
          deferred = true;
          continue;
        }

        requests.push(request);
        if (budgeted) {
          backendRequests += 1;
          if (request.cacheSignature) {
            plannedBackendSignatures.add(request.cacheSignature);
          }
          if (nearViewport) {
            nearRequests += 1;
          } else {
            farRequests += 1;
          }
        }
      }

      return { requests, deferred };
    }

    createTranslationRequest(node) {
      if (!node?.isConnected || node.closest(".dt-translation")) {
        return null;
      }

      if (!this.client.isAvailable?.()) {
        return null;
      }

      const settings = this.getSettings();
      if (this.embed.isEmbedNode(node) && settings.bilingual) {
        this.embed.restoreOriginal(node);
      }

      const originalText = this.getOriginalText(node);
      if (!shouldTranslateText(originalText)) {
        this.clearNodeTranslation(node);
        return null;
      }

      const targetLang = settings.yourLanguage;
      const signature = this.createSignature(originalText, targetLang, node, settings);
      if (this.state.isRendered(node, signature)) {
        if (this.isRenderedTranslationCurrent(node, originalText, targetLang, signature, settings)) {
          this.syncMessageDisplay(node);
          return null;
        }

        this.clearNodeTranslation(node);
      } else if (this.hasRenderedTranslationArtifacts(node)) {
        this.clearNodeTranslation(node);
      }
      if (!this.state.canRequest(node, signature, FAILED_RETRY_DELAY_MS)) {
        return null;
      }

      const request = {
        node,
        originalText,
        targetLang,
        signature,
        settings,
        backendCost: 1
      };

      if (!this.embed.isEmbedNode(node)) {
        request.inlineProtection = createIncomingInlineProtection(node, originalText);
        request.cacheSignature = this.createTextCacheSignature(
          originalText,
          targetLang,
          node,
          request.inlineProtection
        );
        if (!this.canUseTextCacheSignature(request.cacheSignature)) {
          return null;
        }
        request.backendCost = this.hasTextCacheOrPending(request.cacheSignature) ? 0 : 1;
      }

      return request;
    }

    async translateRequest(request) {
      const { node, originalText, targetLang, signature, settings } = request;
      const pendingToken = this.state.markPending(node, signature);
      this.activeTranslationRequests += request.backendCost;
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

        await this.translateTextNode(request, generation);
      } catch (error) {
        this.state.markFailed(node, pendingToken);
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
        this.activeTranslationRequests = Math.max(0, this.activeTranslationRequests - request.backendCost);
        this.state.clearPending(node, pendingToken);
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
        if (!this.embed.renderExternal(node, mount, sectionTranslations, settings)) {
          return;
        }
        logger.info("incoming embed translation rendered", {
          targetLang,
          sectionCount: sectionTranslations.length
        });
      } else {
        if (!this.embed.renderInPlace(node, sectionTranslations, getNodeTranslationMount)) {
          return;
        }
        logger.info("incoming embed translation rendered in place", {
          targetLang,
          sectionCount: sectionTranslations.length
        });
      }

      this.state.clearFailed(node);
      this.state.markRendered(node, signature);
    }

    async translateTextNode(request, generation) {
      const { node, originalText, targetLang, signature, cacheSignature } = request;
      const payload = await this.getTextTranslationPayload(request);
      if (!this.isCurrentRequest(node, originalText, targetLang, signature, generation)) {
        logger.debug("incoming translation discarded", {
          reason: "stale-node-text-or-settings",
          targetLang,
          length: originalText.length
        });
        return;
      }

      const inlineProtection = createIncomingInlineProtection(node, originalText);
      if (cacheSignature !== this.createTextCacheSignature(originalText, targetLang, node, inlineProtection)) {
        logger.debug("incoming translation discarded", {
          reason: "stale-inline-structure",
          targetLang,
          length: originalText.length
        });
        return;
      }

      if (payload.skipped ||
        !payload.translated ||
        payload.translated === originalText ||
        payload.translated === inlineProtection.text) {
        logger.info("incoming translation skipped", {
          targetLang,
          lang: payload.lang,
          reason: payload.reason || "same-or-empty"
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

      hydrateInlineItems(inlineProtection.items, payload.inlineItems);
      this.renderTranslation(node, mount, payload.translated, inlineProtection.items);
      this.state.clearFailed(node);
      logger.info("incoming translation rendered", {
        targetLang,
        lang: payload.lang,
        cached: Boolean(payload.cached),
        translatedLength: String(payload.translated || "").length
      });
      this.state.markRendered(node, signature);
    }

    async getTextTranslationPayload(request) {
      const cached = this.state.getCachedSignature(request.cacheSignature);
      if (cached) {
        return { ...cached, cached: true };
      }

      const pending = this.state.getPendingSignature(request.cacheSignature);
      if (pending) {
        return pending;
      }

      const cacheGeneration = this.state.getGeneration();
      const promise = this.createTextTranslationPayload(request)
        .then((payload) => {
          if (this.state.getGeneration() === cacheGeneration) {
            if (payload.cacheable !== false) {
              this.state.setCachedSignature(request.cacheSignature, payload);
            }
            this.state.clearSignatureFailed(request.cacheSignature);
          }
          return payload;
        })
        .catch((error) => {
          if (this.state.getGeneration() === cacheGeneration) {
            this.state.markSignatureFailed(request.cacheSignature);
          }
          throw error;
        })
        .finally(() => {
          this.state.clearPendingSignature(request.cacheSignature, promise);
        });
      this.state.setPendingSignature(request.cacheSignature, promise);
      return promise;
    }

    async createTextTranslationPayload({ inlineProtection, originalText, targetLang }) {
      const result = await this.client.translate(inlineProtection.text, targetLang, {
        from: "auto"
      });
      const translated = result.text;
      if (result.skipped || !translated || translated === originalText || translated === inlineProtection.text) {
        return {
          type: "text",
          skipped: true,
          translated,
          lang: result.lang,
          reason: result.reason || "same-or-empty",
          inlineItems: []
        };
      }

      const inlineItems = createInlinePayloadItems(inlineProtection.items);
      const inlineResult = await translateIncomingInlineItems(inlineItems, targetLang, this.client, logger);
      return {
        type: "text",
        skipped: false,
        translated,
        lang: result.lang,
        reason: "",
        cacheable: !inlineResult.failed,
        inlineItems: inlineItems.map((item) => ({
          token: item.token,
          text: item.text,
          identity: item.identity,
          translatedText: item.translatedText || ""
        }))
      };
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
      const extra = {
        embedMode: this.embed.isEmbedNode(node) ? (settings.bilingual ? "external" : "in-place") : "none"
      };

      if (node && this.embed.isEmbedNode(node)) {
        extra.embedStructure = this.embed.getStructureSignature(node);
      } else if (node) {
        extra.rich = isRichMessageNode(node) ? "rich" : "plain";
        extra.inlineStructure = createInlineStructureSignature(node, text);
      }

      return createTranslationSignature(text, targetLang, extra);
    }

    createTextCacheSignature(text, targetLang, node, inlineProtection) {
      return createTranslationSignature(text, targetLang, {
        kind: this.getTranslationKind(node),
        rich: isRichMessageNode(node) ? "rich" : "plain",
        requestText: inlineProtection.text,
        inlineItems: createInlineItemsSignature(inlineProtection.items)
      });
    }

    canUseTextCacheSignature(cacheSignature) {
      return Boolean(this.state.hasCachedSignature(cacheSignature) ||
        this.state.hasPendingSignature(cacheSignature) ||
        this.state.canStartSignature(cacheSignature, FAILED_RETRY_DELAY_MS));
    }

    hasTextCacheOrPending(cacheSignature) {
      return Boolean(this.state.hasCachedSignature(cacheSignature) ||
        this.state.hasPendingSignature(cacheSignature));
    }

    isRenderedTranslationCurrent(node, originalText, targetLang, signature, settings) {
      if (this.createSignature(originalText, targetLang, node, settings) !== signature) {
        return false;
      }

      if (this.isReferenceNode(node)) {
        const original = node.querySelector(":scope > .dt-reference-original");
        const mount = node.querySelector(":scope > .dt-translation[data-kind='reference'][data-translated='true']");
        return Boolean(original && mount);
      }

      if (this.embed.isEmbedNode(node)) {
        if (!settings.bilingual) {
          return node.dataset.dtEmbedTranslated === "true" && this.embed.hasOriginal(node);
        }

        return getNodeTranslationMount(node)?.dataset?.translated === "true";
      }

      if (this.shouldRenderRichTextReplacement(node, settings)) {
        return getRichReplacementMount(node)?.dataset?.translated === "true";
      }

      return getNodeTranslationMount(node)?.dataset?.translated === "true";
    }

    hasRenderedTranslationArtifacts(node) {
      if (this.isReferenceNode(node)) {
        return node.classList.contains("dt-reference-translated") ||
          Boolean(node.querySelector(":scope > .dt-reference-original, :scope > .dt-translation"));
      }

      return Boolean(getNodeTranslationMount(node)) ||
        node.dataset.dtEmbedTranslated === "true";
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
      this.clearDeferredScan();
      this.removeAllTranslations();
      this.restoreHiddenOriginals();
      this.scan();
    }

    scheduleDeferredScan() {
      if (this.deferredScanTimer) {
        return;
      }

      this.deferredScanTimer = window.setTimeout(() => {
        this.deferredScanTimer = 0;
        this.scan();
      }, DEFERRED_SCAN_DELAY_MS);
    }

    clearDeferredScan() {
      window.clearTimeout(this.deferredScanTimer);
      this.deferredScanTimer = 0;
    }

    stop() {
      this.clearDeferredScan();
    }
  }

  function sortMessageNodesForTranslation(nodes) {
    const viewportHeight = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 1);
    const viewportCenter = viewportHeight / 2;

    return [...nodes].sort((left, right) => {
      return getViewportPriority(left, viewportCenter, viewportHeight) -
        getViewportPriority(right, viewportCenter, viewportHeight);
    });
  }

  function isNearViewport(node) {
    const viewportHeight = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 1);
    const margin = viewportHeight * NEAR_VIEWPORT_MARGIN_RATIO;
    const rect = node.getBoundingClientRect();
    return rect.bottom >= -margin && rect.top <= viewportHeight + margin;
  }

  function getViewportPriority(node, viewportCenter, viewportHeight) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom >= 0 && rect.top <= viewportHeight) {
      return Math.abs((rect.top + rect.bottom) / 2 - viewportCenter);
    }

    if (rect.top > viewportHeight) {
      return viewportHeight + rect.top - viewportHeight;
    }

    return viewportHeight * 2 + Math.abs(rect.bottom);
  }

  function createInlinePayloadItems(items) {
    return (items || []).map((item) => ({
      token: item.token,
      text: item.text,
      identity: getInlineItemIdentity(item),
      translatedText: ""
    }));
  }

  function hydrateInlineItems(items, payloadItems) {
    if (!items?.length || !payloadItems?.length) {
      return;
    }

    const translatedByKey = new Map(payloadItems.map((item) => [createInlineItemKey(item), item.translatedText || ""]));
    for (const item of items) {
      const translatedText = translatedByKey.get(createInlineItemKey(item));
      if (translatedText) {
        item.translatedText = translatedText;
      }
    }
  }

  function createInlineStructureSignature(node, text) {
    const clone = node.cloneNode(true);
    for (const translation of clone.querySelectorAll?.(".dt-translation") || []) {
      translation.remove();
    }

    return createInlineItemsSignature(createIncomingInlineProtection(clone, text).items);
  }

  function createInlineItemsSignature(items) {
    return (items || []).map(createInlineItemKey).join("|");
  }

  function createInlineItemKey(item) {
    return `${item.token}:${item.text}:${item.identity || getInlineItemIdentity(item)}`;
  }

  function getInlineItemIdentity(item) {
    const element = item?.element;
    if (!element) {
      return item?.identity || "";
    }

    return [
      element.getAttribute("href") || "",
      element.getAttribute("aria-label") || "",
      element.getAttribute("role") || "",
      element.getAttribute("data-list-item-id") || "",
      element.getAttribute("data-dnd-name") || ""
    ].join("\u001f");
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    IncomingTranslator
  };
})(globalThis);
