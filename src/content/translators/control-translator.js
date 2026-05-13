(function initControlTranslator(global) {
  const {
    DiscordDomAdapter,
    Logger,
    TextTargetTranslator,
    normalizeText,
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("controls");

  // Text parsing.
  const LEADING_ICON_PATTERN = /^((?:[\p{Extended_Pictographic}\p{Emoji_Presentation}\u200d\ufe0f]|\s)+)(.+)$/u;

  class ControlTranslator {
    constructor(getSettings, client) {
      this.runner = new TextTargetTranslator({
        getSettings,
        client,
        logger,
        isEnabled: (settings) => settings.enabled && settings.controlTranslate,
        findTargets: (root) => DiscordDomAdapter.findControlNodes(root),
        getStateNode: (control) => control,
        getText: getControlText,
        getRequestText: (control, originalText) => splitLeadingIcon(originalText).text,
        getValidationText: (control, originalText, requestText) => requestText,
        isUsableTarget: hasControlTextTarget,
        onPending: (control) => control.classList.add("dt-control-translating"),
        onStale: clearPendingControlState,
        formatTranslatedText: (control, originalText, translated) => splitLeadingIcon(originalText).prefix + translated,
        renderTranslation,
        clearTranslation,
        renderedSelector: ".dt-control-translated, .dt-control-translating",
        scanLogMessage: "control scan found nodes",
        errorLogMessage: "control translation failed"
      });
    }

    scan(root = document) {
      return this.runner.scan(root);
    }

    async translateControl(control) {
      return this.runner.translateTarget(control);
    }

    removeAllTranslations() {
      this.runner.removeAllTranslations();
    }

    invalidate() {
      this.runner.invalidate();
    }
  }

  function getControlText(control) {
    return DiscordDomAdapter.getControlText(control).text;
  }

  function hasControlTextTarget(control) {
    return Boolean(DiscordDomAdapter.getControlText(control).target);
  }

  function clearPendingControlState(control, stateNode, signature, state) {
    if (state.isPending(stateNode, signature)) {
      control.classList.remove("dt-control-translating");
    }
  }

  function renderTranslation(control, originalText, translated) {
    const textTarget = DiscordDomAdapter.getControlText(control).target;
    if (!textTarget?.isConnected) {
      return false;
    }

    control.classList.remove("dt-control-translated", "dt-control-translating");
    control.classList.add("dt-control-translated");
    if (control.dataset.dtControlOriginalTitle === undefined) {
      control.dataset.dtControlOriginalTitle = control.getAttribute("title") || "";
    }
    control.dataset.dtControlSourceText = originalText;
    control.dataset.dtControlRenderedText = translated;
    control.title = `${originalText}\n${translated}`;

    if (textTarget.dataset.dtControlTargetOriginalText === undefined) {
      textTarget.dataset.dtControlTargetOriginalText = textTarget.textContent || "";
    }
    textTarget.textContent = translated;
    return true;
  }

  function clearTranslation(control) {
    const renderedText = control.dataset.dtControlRenderedText || "";
    control.classList.remove("dt-control-translated", "dt-control-translating");
    delete control.dataset.dtControlSourceText;
    delete control.dataset.dtControlRenderedText;
    if (control.dataset.dtControlOriginalTitle !== undefined) {
      const originalTitle = control.dataset.dtControlOriginalTitle;
      if (originalTitle) {
        control.setAttribute("title", originalTitle);
      } else {
        control.removeAttribute("title");
      }
      delete control.dataset.dtControlOriginalTitle;
    }

    const targets = [];
    if (control.dataset.dtControlTargetOriginalText !== undefined) {
      targets.push(control);
    }
    targets.push(...control.querySelectorAll("[data-dt-control-target-original-text]"));
    for (const target of targets) {
      if (!renderedText || target.textContent === renderedText) {
        target.textContent = target.dataset.dtControlTargetOriginalText;
      }
      delete target.dataset.dtControlTargetOriginalText;
    }
  }

  function splitLeadingIcon(text) {
    const value = normalizeText(text);
    const match = value.match(LEADING_ICON_PATTERN);
    if (!match) {
      return {
        prefix: "",
        text: value
      };
    }

    return {
      prefix: match[1],
      text: normalizeText(match[2])
    };
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    ControlTranslator
  };
})(globalThis);
