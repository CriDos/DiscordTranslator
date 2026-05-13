(function initIncomingInline(global) {
  const {
    shouldTranslateText
  } = global.DiscordTranslator;

  const PRESERVED_INLINE_SELECTOR = "[class*='mention' i], a[href]";
  const INLINE_TOKEN_PATTERN = /\bDTINLINE(\d+)\b/g;

  function createInlineProtection(node, text) {
    const items = getPreservedInlineNodes(node);
    if (!items.length) {
      return { text, items };
    }

    let protectedText = String(text || "");
    const protectedItems = [];
    for (const item of items) {
      if (!protectedText.includes(item.text)) {
        continue;
      }

      item.token = `DTINLINE${protectedItems.length}`;
      protectedText = replaceFirst(protectedText, item.text, item.token);
      protectedItems.push(item);
    }

    return {
      text: protectedText,
      items: protectedItems
    };
  }

  async function translateInlineItems(items, targetLang, client, logger) {
    if (!items?.length) {
      return { failed: 0 };
    }

    let failed = 0;
    await Promise.all(items.map(async (item) => {
      if (!shouldTranslateText(item.text)) {
        return;
      }

      try {
        const result = await client.translate(item.text, targetLang, {
          from: "auto"
        });
        const translated = normalizeInlineText(result.text || "");
        if (!result.skipped && translated && translated !== item.text) {
          item.translatedText = translated;
        }
      } catch (error) {
        failed += 1;
        if (error?.name !== "ExtensionContextUnavailableError") {
          logger.warn("inline mention translation failed", {
            length: item.text.length,
            error
          });
        }
      }
    }));

    return { failed };
  }

  function createTranslatedFragment(originalNode, translated, preservedItems = null) {
    const fragment = document.createDocumentFragment();
    const mentions = preservedItems || getPreservedInlineNodes(originalNode);
    if (!mentions.length) {
      fragment.appendChild(document.createTextNode(translated));
      return fragment;
    }

    if (preservedItems) {
      appendTextWithInlineTokens(fragment, translated, preservedItems);
    } else {
      appendTextWithPreservedNodes(fragment, translated, mentions);
    }
    return fragment;
  }

  function sanitizeClonedTree(clone) {
    const nodes = [clone, ...clone.querySelectorAll?.("*") || []];
    for (const node of nodes) {
      node.removeAttribute?.("id");
      node.removeAttribute?.("aria-describedby");
      node.removeAttribute?.("aria-controls");
      node.removeAttribute?.("aria-owns");
      node.removeAttribute?.("data-list-item-id");
    }
  }

  function getPreservedInlineNodes(node) {
    return [...node.querySelectorAll(PRESERVED_INLINE_SELECTOR)]
      .filter(isPreservedInlineNode)
      .map((element) => ({
        text: normalizeInlineText(element.textContent || element.innerText || ""),
        element
      }))
      .filter((item) => item.text);
  }

  function isPreservedInlineNode(element) {
    if (element.matches("[class*='mention' i]")) {
      return true;
    }

    return element.matches("a[href]") && /^https?:\/\//i.test(element.getAttribute("href") || "");
  }

  function appendTextWithPreservedNodes(fragment, text, mentions) {
    const value = String(text || "");
    let index = 0;

    while (index < value.length) {
      const match = findNextPreservedNode(value, index, mentions);
      if (!match) {
        fragment.appendChild(document.createTextNode(value.slice(index)));
        return;
      }

      if (match.index > index) {
        fragment.appendChild(document.createTextNode(value.slice(index, match.index)));
      }
      fragment.appendChild(createPreservedInlineClone(match.mention.element, match.mention.translatedText));
      match.mention.used = true;
      index = match.index + match.mention.text.length;
    }
  }

  function appendTextWithInlineTokens(fragment, text, items) {
    const value = String(text || "");
    let lastIndex = 0;
    let matched = false;

    for (const match of value.matchAll(INLINE_TOKEN_PATTERN)) {
      const index = Number(match[1]);
      const item = items[index];
      if (!item) {
        continue;
      }

      if (match.index > lastIndex) {
        fragment.appendChild(document.createTextNode(value.slice(lastIndex, match.index)));
      }
      fragment.appendChild(createPreservedInlineClone(item.element, item.translatedText));
      item.used = true;
      matched = true;
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < value.length) {
      fragment.appendChild(document.createTextNode(value.slice(lastIndex)));
    }

    if (!matched) {
      appendMissingPreservedNodes(fragment, items);
    }
  }

  function appendMissingPreservedNodes(fragment, items) {
    for (const item of items) {
      if (item.used) {
        continue;
      }
      fragment.appendChild(document.createTextNode(" "));
      fragment.appendChild(createPreservedInlineClone(item.element, item.translatedText));
      item.used = true;
    }
  }

  function findNextPreservedNode(text, start, mentions) {
    let best = null;
    for (const mention of mentions) {
      if (mention.used) {
        continue;
      }

      const index = text.indexOf(mention.text, start);
      if (index === -1) {
        continue;
      }

      if (!best || index < best.index || (index === best.index && mention.text.length > best.mention.text.length)) {
        best = { index, mention };
      }
    }

    return best;
  }

  function createPreservedInlineClone(element, translatedText = "") {
    const href = element.matches("a[href]") ? element.getAttribute("href") : "";
    const clone = element.cloneNode(true);
    sanitizeClonedTree(clone);
    if (href && /^https?:\/\//i.test(href)) {
      clone.href = href;
      clone.rel = "noreferrer noopener";
      clone.target = "_blank";
    }
    const text = normalizeInlineText(element.textContent || element.innerText || "");
    const displayText = normalizeInlineText(translatedText) || text;
    if (normalizeInlineText(clone.textContent || "") !== displayText) {
      setCloneDisplayText(clone, displayText);
    }
    clone.setAttribute("role", element.getAttribute("role") || (href ? "link" : "button"));
    clone.tabIndex = 0;
    clone.title = element.getAttribute("title") || element.getAttribute("aria-label") || text;
    clone.addEventListener("click", (event) => {
      if (href) {
        return;
      }
      event.preventDefault();
      element.click?.();
    });
    clone.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") {
        return;
      }
      event.preventDefault();
      clone.click();
    });
    clone.classList.add("dt-preserved-inline");
    return clone;
  }

  function setCloneDisplayText(clone, text) {
    const target = clone.querySelector?.("[class*='name'] span") ||
      clone.querySelector?.("[class*='name']") ||
      findLastTextLeaf(clone);
    if (target) {
      target.textContent = text;
      return;
    }

    clone.textContent = text;
  }

  function findLastTextLeaf(root) {
    const leaves = [...root.querySelectorAll?.("*") || []]
      .filter((node) => !node.children.length && normalizeInlineText(node.textContent || ""));
    return leaves[leaves.length - 1] || null;
  }

  function replaceFirst(value, search, replacement) {
    const index = value.indexOf(search);
    if (index === -1) {
      return value;
    }

    return `${value.slice(0, index)}${replacement}${value.slice(index + search.length)}`;
  }

  function normalizeInlineText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    createIncomingInlineProtection: createInlineProtection,
    createIncomingTranslatedFragment: createTranslatedFragment,
    sanitizeIncomingClonedTree: sanitizeClonedTree,
    translateIncomingInlineItems: translateInlineItems
  };
})(globalThis);
