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

    async translateSections(node, targetLang) {
      this.captureOriginal(node);
      const sections = getEmbedTextSections(node);
      const translations = await Promise.all(sections.map(async (section) => {
        const text = getCleanText(section);
        if (!shouldTranslateText(text)) {
          return null;
        }

        const inlineProtection = createIncomingInlineProtection(section, text);
        try {
          const result = await this.client.translate(inlineProtection.text, targetLang, {
            from: "auto"
          });
          const translated = result.text;
          if (result.skipped || !translated || translated === text) {
            return null;
          }

          await translateIncomingInlineItems(inlineProtection.items, targetLang, this.client, this.logger);
          return {
            section,
            translated,
            preservedItems: inlineProtection.items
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

      const cloneSections = getEmbedTextSections(clone);
      for (const [index, item] of translations.entries()) {
        const section = cloneSections[index];
        if (!section) {
          continue;
        }
        section.replaceChildren(createIncomingTranslatedFragment(section, item.translated, item.preservedItems));
      }

      mount.replaceChildren(clone);
      mount.dataset.kind = "message";
      mount.dataset.bilingual = String(Boolean(settings.bilingual));
      mount.dataset.keepOriginal = "true";
      mount.dataset.style = "embed";
      mount.dataset.translated = "true";
      originalNode.classList.remove("dt-original-hidden");
    }

    renderInPlace(node, translations, getMount) {
      this.captureOriginal(node);
      const mount = getMount(node);
      mount?.remove();

      for (const item of translations) {
        if (!item.section.isConnected || !node.contains(item.section)) {
          continue;
        }
        item.section.replaceChildren(createIncomingTranslatedFragment(item.section, item.translated, item.preservedItems));
      }

      node.dataset.dtEmbedTranslated = "true";
      node.classList.remove("dt-original-hidden");
    }

    captureOriginal(node) {
      if (!this.isEmbedNode(node) || this.originals.has(node)) {
        return;
      }

      this.originals.set(node, {
        html: node.innerHTML,
        text: getCleanText(node)
      });
    }

    restoreOriginal(node) {
      const original = this.originals.get(node);
      if (!original) {
        node?.removeAttribute?.("data-dt-embed-translated");
        return;
      }

      if (node.innerHTML !== original.html) {
        node.innerHTML = original.html;
      }
      node.removeAttribute("data-dt-embed-translated");
    }
  }

  function getEmbedTextSections(node) {
    return [...node.querySelectorAll?.(EMBED_TEXT_SELECTOR) || []]
      .filter((section) => !section.closest(".dt-translation") && shouldTranslateText(getCleanText(section)));
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    IncomingEmbedTranslator
  };
})(globalThis);
