(function initTooltipTranslator(global) {
  const {
    DiscordDomAdapter,
    Logger,
    TextTargetTranslator,
    normalizeText,
    shouldTranslateText
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("tooltips");

  const TOOLTIP_MAX_TEXT_LENGTH = 180;

  class TooltipTranslator {
    constructor(getSettings, client) {
      this.runner = new TextTargetTranslator({
        getSettings,
        client,
        logger,
        isEnabled: (settings) => settings.enabled && settings.channelTranslate,
        findTargets: (root) => DiscordDomAdapter.findTooltipTargets(root, isUsableTooltipTarget),
        getStateNode: (target) => target,
        getText: getTooltipText,
        renderTranslation,
        clearTranslation,
        renderedSelector: ".dt-tooltip-translated",
        scanLogMessage: "tooltip scan found targets",
        errorLogMessage: "tooltip translation failed",
        errorLevel: "warn"
      });
    }

    scan(root = document) {
      return this.runner.scan(root);
    }

    async translateTarget(target) {
      return this.runner.translateTarget(target);
    }

    removeAllTranslations() {
      this.runner.removeAllTranslations();
    }

    invalidate() {
      this.runner.invalidate();
    }
  }

  function isUsableTooltipTarget(target) {
    if (!target?.isConnected || target.closest(".dt-translation, .dt-composer-panel")) {
      return false;
    }

    const text = getTooltipText(target);
    return Boolean(text) &&
      text.length <= TOOLTIP_MAX_TEXT_LENGTH &&
      !text.includes("\n") &&
      shouldTranslateText(text);
  }

  function getTooltipText(target) {
    return normalizeText(target.dataset.dtTooltipOriginalText || target.textContent || "");
  }

  function renderTranslation(target, originalText, translated) {
    if (target.dataset.dtTooltipOriginalText === undefined) {
      target.dataset.dtTooltipOriginalText = target.textContent || "";
    }
    target.dataset.dtTooltipRenderedText = translated;
    target.textContent = translated;
    target.classList.add("dt-tooltip-translated");
    target.removeAttribute("title");
  }

  function clearTranslation(target) {
    const renderedText = target.dataset.dtTooltipRenderedText || "";
    if (target.dataset.dtTooltipOriginalText !== undefined) {
      if (!renderedText || target.textContent === renderedText) {
        target.textContent = target.dataset.dtTooltipOriginalText;
      }
      delete target.dataset.dtTooltipOriginalText;
    }
    delete target.dataset.dtTooltipRenderedText;
    target.classList.remove("dt-tooltip-translated");
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    TooltipTranslator
  };
})(globalThis);
