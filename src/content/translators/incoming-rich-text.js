(function initIncomingRichText(global) {
  const {
    getCleanText,
    shouldTranslateText
  } = global.DiscordTranslator;

  // Rich messages keep the original visible because flattening them loses formatting.
  const RICH_MESSAGE_SELECTOR = [
    "blockquote",
    "pre",
    "code",
    "h1",
    "h2",
    "h3",
    "strong",
    "em",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "[class*='blockquote']",
    "[class*='emojiContainer']"
  ].join(",");
  const RICH_ORIGINAL_TEXT_CLASS = "dt-rich-original-text";
  const RICH_ORIGINAL_HIDDEN_CLASS = "dt-rich-original-hidden";
  const RICH_METADATA_SELECTOR = "[class*='edited'], [class*='hiddenVisually'], [class*='timestamp'], time";

  function getNodeTranslationMount(node) {
    const richReplacement = node.querySelector?.(":scope > .dt-translation[data-rich-replacement='true']");
    if (richReplacement) {
      return richReplacement;
    }

    const next = node.nextElementSibling;
    return next?.classList?.contains("dt-translation") ? next : null;
  }

  function isRichMessageNode(node) {
    return Boolean(node.matches?.(RICH_MESSAGE_SELECTOR) || node.querySelector?.(RICH_MESSAGE_SELECTOR));
  }

  function getRichTranslatableText(node) {
    const clone = node.cloneNode(true);
    for (const ignored of clone.querySelectorAll(`.dt-translation, pre, code, ${RICH_METADATA_SELECTOR}`)) {
      ignored.remove();
    }

    return getCleanText(clone);
  }

  function getRichReplacementMount(node) {
    return node.querySelector?.(":scope > .dt-translation[data-rich-replacement='true']") || null;
  }

  function getOrCreateRichReplacementMount(node) {
    let mount = getRichReplacementMount(node);
    if (mount) {
      return mount;
    }

    mount = document.createElement("div");
    mount.className = "dt-translation";
    mount.dataset.richReplacement = "true";

    const firstText = node.querySelector(`:scope > .${RICH_ORIGINAL_TEXT_CLASS}`);
    node.insertBefore(mount, firstText || node.firstChild);
    return mount;
  }

  function ensureRichOriginalTextWrappers(node) {
    for (const child of [...node.childNodes]) {
      if (isIgnorableRichOriginalNode(child)) {
        continue;
      }

      if (child.nodeType === Node.TEXT_NODE) {
        if (!child.textContent.trim()) {
          continue;
        }
        const wrapper = document.createElement("span");
        wrapper.className = RICH_ORIGINAL_TEXT_CLASS;
        child.parentNode.insertBefore(wrapper, child);
        wrapper.appendChild(child);
        continue;
      }

      if (child.nodeType === Node.ELEMENT_NODE && !child.classList.contains(RICH_ORIGINAL_TEXT_CLASS)) {
        child.classList.add(RICH_ORIGINAL_TEXT_CLASS);
      }
    }
  }

  function isIgnorableRichOriginalNode(node) {
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }

    return node.classList.contains("dt-translation") ||
      node.matches(RICH_METADATA_SELECTOR) ||
      node.matches("pre, code") ||
      Boolean(node.querySelector("pre, code"));
  }

  function canReplaceRichOriginalText(node) {
    let hasReplaceableText = false;

    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        hasReplaceableText = hasReplaceableText || Boolean(child.textContent.trim());
        continue;
      }

      if (child.nodeType !== Node.ELEMENT_NODE ||
        child.classList.contains("dt-translation") ||
        child.matches(RICH_METADATA_SELECTOR)) {
        continue;
      }

      if (child.matches("pre, code")) {
        continue;
      }

      if (child.querySelector("pre, code")) {
        if (shouldTranslateText(getRichTranslatableText(child))) {
          return false;
        }
        continue;
      }

      hasReplaceableText = hasReplaceableText || shouldTranslateText(getCleanText(child));
    }

    return hasReplaceableText;
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    IncomingRichText: {
      RICH_ORIGINAL_HIDDEN_CLASS,
      RICH_ORIGINAL_TEXT_CLASS,
      canReplaceRichOriginalText,
      ensureRichOriginalTextWrappers,
      getNodeTranslationMount,
      getOrCreateRichReplacementMount,
      getRichReplacementMount,
      getRichTranslatableText,
      isRichMessageNode
    }
  };
})(globalThis);
