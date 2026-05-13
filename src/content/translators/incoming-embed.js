(function initIncomingEmbed(global) {
  const {
    EMBED_MESSAGE_SELECTOR,
    createIncomingInlineProtection,
    createIncomingTranslatedFragment,
    getCleanText,
    sanitizeIncomingClonedTree,
    shouldTranslateText,
    translateIncomingInlineItems
  } = global.DiscordTranslator;

  const EMBED_SELECTOR = EMBED_MESSAGE_SELECTOR || "article[class*='embed']";
  const EMBED_TEXT_SELECTOR = [
    "[class*='embedTitle']",
    "[class*='embedDescription']",
    "[class*='embedFieldName']",
    "[class*='embedFieldValue']",
    "[class*='embedFooterText']"
  ].join(",");

  class IncomingEmbedTranslator {
    constructor(client, logger) {
      this.client = client;
      this.logger = logger;
      this.originals = new WeakMap();
    }

    isEmbedNode(node) {
      return Boolean(node?.matches?.(EMBED_SELECTOR));
    }

    getOriginalText(node) {
      const original = node?.dataset?.dtEmbedTranslated === "true"
        ? this.originals.get(node)
        : null;
      return original?.text || getCleanText(node);
    }

    shouldRenderInPlace(node, settings) {
      return this.isEmbedNode(node) && !settings.bilingual;
    }

    hasOriginal(node) {
      return this.originals.has(node);
    }

    getStructureSignature(node) {
      const original = node?.dataset?.dtEmbedTranslated === "true"
        ? this.originals.get(node)
        : null;
      if (original?.structure) {
        return original.structure;
      }

      return createSectionSignature(node);
    }

    async translateSections(node, targetLang) {
      const sections = getEmbedTextSectionItems(node);
      const translations = await Promise.all(sections.map(async ({ section, text, index }) => {
        if (!shouldTranslateText(text)) {
          return null;
        }

        const inlineProtection = createIncomingInlineProtection(section, text);
        try {
          const result = await this.client.translate(inlineProtection.text, targetLang, {
            from: "auto"
          });
          const translated = result.text;
          if (result.skipped || !translated || translated === text || translated === inlineProtection.text) {
            return null;
          }

          await translateIncomingInlineItems(inlineProtection.items, targetLang, this.client, this.logger);
          return {
            index,
            section,
            text,
            translated,
            inlineItems: inlineProtection.items.map((item) => ({
              token: item.token,
              text: item.text,
              identity: getInlineItemIdentity(item),
              translatedText: item.translatedText || ""
            }))
          };
        } catch (error) {
          if (error?.name === "ExtensionContextUnavailableError") {
            throw error;
          }
          this.logger.warn("embed section translation failed", {
            length: text.length,
            error
          });
          return null;
        }
      }));

      return translations.filter(Boolean);
    }

    renderExternal(originalNode, mount, translations, settings) {
      const clone = originalNode.cloneNode(true);
      sanitizeIncomingClonedTree(clone);

      const cloneSections = getEmbedTextSectionItems(clone);
      const usedSections = new Set();
      let rendered = 0;
      for (const item of translations) {
        const section = findCurrentSection(cloneSections, item, usedSections);
        if (!section) {
          continue;
        }
        usedSections.add(section);
        if (renderSectionTranslation(section, item)) {
          rendered += 1;
        }
      }

      if (!rendered) {
        return false;
      }

      mount.replaceChildren(clone);
      mount.dataset.kind = "message";
      mount.dataset.bilingual = String(Boolean(settings.bilingual));
      mount.dataset.keepOriginal = "true";
      mount.dataset.style = "embed";
      mount.dataset.translated = "true";
      originalNode.classList.remove("dt-original-hidden");
      return true;
    }

    renderInPlace(node, translations, getMount) {
      const currentSections = getEmbedTextSectionItems(node);
      const usedSections = new Set();
      const renderItems = [];
      for (const item of translations) {
        const section = findCurrentSection(currentSections, item, usedSections, node);
        if (!section) {
          continue;
        }
        usedSections.add(section);
        renderItems.push({ section, item });
      }

      if (!renderItems.length) {
        return false;
      }

      this.captureOriginal(node);
      const mount = getMount(node);
      mount?.remove();

      let rendered = 0;
      for (const { section, item } of renderItems) {
        if (renderSectionTranslation(section, item)) {
          rendered += 1;
        }
      }

      if (!rendered) {
        this.clearOriginal(node);
        return false;
      }

      node.dataset.dtEmbedTranslated = "true";
      node.classList.remove("dt-original-hidden");
      return true;
    }

    captureOriginal(node) {
      if (!this.isEmbedNode(node) || this.originals.has(node)) {
        return;
      }

      this.originals.set(node, {
        html: node.innerHTML,
        text: getCleanText(node),
        structure: createSectionSignature(node)
      });
    }

    clearOriginal(node) {
      this.originals.delete(node);
    }

    restoreOriginal(node) {
      if (node?.dataset?.dtEmbedTranslated !== "true") {
        node?.removeAttribute?.("data-dt-embed-translated");
        return;
      }

      const original = this.originals.get(node);
      if (!original) {
        node?.removeAttribute?.("data-dt-embed-translated");
        return;
      }

      if (node.innerHTML !== original.html) {
        node.innerHTML = original.html;
      }
      node.removeAttribute("data-dt-embed-translated");
      this.originals.delete(node);
    }
  }

  function getEmbedTextSectionItems(node) {
    return [...node.querySelectorAll?.(EMBED_TEXT_SELECTOR) || []]
      .map((section) => ({
        section,
        text: getCleanText(section)
      }))
      .filter(({ section, text }) => !section.closest(".dt-translation") && shouldTranslateText(text))
      .map((item, index) => ({
        ...item,
        index
      }));
  }

  function findCurrentSection(sections, item, usedSections, root = null) {
    if (root && item.section.isConnected && root.contains(item.section) && sectionMatchesItem(item.section, item) &&
      !usedSections.has(item.section)) {
      return item.section;
    }

    const current = sections[item.index];
    if (current && sectionMatchesItem(current.section, item) && !usedSections.has(current.section)) {
      return current.section;
    }

    return sections.find(({ section }) => sectionMatchesItem(section, item) && !usedSections.has(section))?.section || null;
  }

  function renderSectionTranslation(section, item) {
    const inlineProtection = createIncomingInlineProtection(section, item.text);
    if (createInlineSignature(inlineProtection.items) !== createInlinePayloadSignature(item.inlineItems)) {
      return false;
    }

    hydrateInlineItems(inlineProtection.items, item.inlineItems);
    section.replaceChildren(createIncomingTranslatedFragment(section, item.translated, inlineProtection.items));
    return true;
  }

  function sectionMatchesItem(section, item) {
    if (getCleanText(section) !== item.text) {
      return false;
    }

    const inlineProtection = createIncomingInlineProtection(section, item.text);
    return createInlineSignature(inlineProtection.items) === createInlinePayloadSignature(item.inlineItems);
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

  function createInlineSignature(items) {
    return (items || [])
      .map(createInlineItemKey)
      .join("|");
  }

  function createInlinePayloadSignature(items) {
    return createInlineSignature(items);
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

  function createSectionSignature(node) {
    return getEmbedTextSectionItems(node)
      .map(({ section, text, index }) => {
        const inlineProtection = createIncomingInlineProtection(section, text);
        return `${index}:${text}:${createInlineSignature(inlineProtection.items)}`;
      })
      .join("\n");
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    IncomingEmbedTranslator
  };
})(globalThis);
