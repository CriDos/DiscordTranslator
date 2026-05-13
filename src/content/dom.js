(function initContentDom(global) {
  // Stable Discord editor/message selectors.
  const MESSAGE_SELECTOR = "div[id^='message-content-']";
  const EMBED_MESSAGE_SELECTOR = "article[class*='embed']";
  const MESSAGE_TEXT_SELECTOR = [
    MESSAGE_SELECTOR,
    EMBED_MESSAGE_SELECTOR
  ].join(",");
  const COMPOSER_SELECTOR = "[role='textbox'][contenteditable='true'][data-slate-editor='true']";

  function getCleanText(node) {
    const clone = node.cloneNode(true);
    for (const extra of clone.querySelectorAll(".dt-translation, .dt-composer-panel")) {
      extra.remove();
    }
    removeMessageMetadata(clone);

    return global.DiscordTranslator.normalizeText(clone.innerText || clone.textContent || "");
  }

  function getComposerText(node) {
    const clone = node.cloneNode(true);
    for (const decoration of clone.querySelectorAll("[data-slate-placeholder], [contenteditable='false']")) {
      decoration.remove();
    }

    return getCleanText(clone);
  }

  function removeMessageMetadata(clone) {
    for (const metadata of clone.querySelectorAll("[class*='hiddenVisually']")) {
      metadata.remove();
    }

    for (const metadata of clone.querySelectorAll(":scope > [class*='edited'], :scope > [class*='timestamp'], :scope > time")) {
      metadata.remove();
    }
  }

  function findComposerContainer(composer) {
    return composer.closest("[class*='channelTextArea']") ||
      composer.closest("form[class*='form']");
  }

  function findMessageNodes(root) {
    const selectors = MESSAGE_TEXT_SELECTOR;
    const nodes = [];

    if (root.nodeType !== Node.ELEMENT_NODE) {
      return nodes;
    }

    if (root.matches(selectors)) {
      nodes.push(root);
    }

    nodes.push(...root.querySelectorAll(selectors));
    return [...new Set(nodes)].filter(isTranslatableMessageNode);
  }

  function isTranslatableMessageNode(node) {
    return Boolean(node?.isConnected) &&
      !node.closest(".dt-translation, .dt-composer-panel") &&
      !node.closest("[class*='embedAuthor'], [class*='embedProvider']");
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    COMPOSER_SELECTOR,
    EMBED_MESSAGE_SELECTOR,
    MESSAGE_SELECTOR,
    findComposerContainer,
    findMessageNodes,
    getCleanText,
    getComposerText
  };
})(globalThis);
