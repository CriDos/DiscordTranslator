(function initForumTranslator(global) {
  const {
    DiscordDomAdapter,
    Logger,
    TextTargetTranslator,
    shouldTranslateText
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("forums");

  class ForumTranslator {
    constructor(getSettings, client) {
      this.runner = new TextTargetTranslator({
        getSettings,
        client,
        logger,
        isEnabled: (settings) => settings.enabled && settings.forumTranslate,
        findTargets: (root) => DiscordDomAdapter.findForumTitleNodes(root),
        getStateNode: (title) => title,
        getText: getTitleText,
        isUsableTarget: isUsableForumTitle,
        renderTranslation,
        clearTranslation,
        renderedSelector: ".dt-forum-title-translated",
        scanLogMessage: "forum scan found titles",
        errorLogMessage: "forum title translation failed"
      });
    }

    scan(root = document) {
      return this.runner.scan(root);
    }

    async translateTitle(title) {
      return this.runner.translateTarget(title);
    }

    removeAllTranslations() {
      this.runner.removeAllTranslations();
    }

    invalidate() {
      this.runner.invalidate();
    }
  }

  function getTitleText(title) {
    return DiscordDomAdapter.getForumTitleText(title);
  }

  function isUsableForumTitle(title) {
    const text = getTitleText(title);
    return Boolean(text) && shouldTranslateText(text);
  }

  function renderTranslation(title, originalText, translated) {
    if (title.dataset.dtForumTargetOriginalText === undefined) {
      title.dataset.dtForumTargetOriginalText = title.textContent || "";
    }
    if (title.dataset.dtForumOriginalTitle === undefined) {
      title.dataset.dtForumOriginalTitle = title.getAttribute("title") || "";
    }

    title.textContent = translated;
    title.title = `${originalText}\n${translated}`;
    title.dataset.dtForumRenderedText = translated;
    title.classList.add("dt-forum-title-translated");
  }

  function clearTranslation(title) {
    const renderedText = title.dataset.dtForumRenderedText || "";
    if (title.dataset.dtForumTargetOriginalText !== undefined) {
      if (!renderedText || title.textContent === renderedText) {
        title.textContent = title.dataset.dtForumTargetOriginalText;
      }
      delete title.dataset.dtForumTargetOriginalText;
    }
    delete title.dataset.dtForumRenderedText;
    if (title.dataset.dtForumOriginalTitle !== undefined) {
      const originalTitle = title.dataset.dtForumOriginalTitle;
      if (originalTitle) {
        title.setAttribute("title", originalTitle);
      } else {
        title.removeAttribute("title");
      }
      delete title.dataset.dtForumOriginalTitle;
    }
    title.classList.remove("dt-forum-title-translated");
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    ForumTranslator
  };
})(globalThis);
