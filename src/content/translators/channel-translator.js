(function initChannelTranslator(global) {
  const {
    DiscordDomAdapter,
    Logger,
    TextTargetTranslator
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("channels");

  class ChannelTranslator {
    constructor(getSettings, client) {
      this.runner = new TextTargetTranslator({
        getSettings,
        client,
        logger,
        isEnabled: (settings) => settings.enabled && settings.channelTranslate,
        findTargets: (root) => DiscordDomAdapter.findChannelItems(root),
        getStateNode: (node) => node,
        beforeTranslate: reconcileStoredChannelState,
        getText: getChannelText,
        isUsableTarget: hasChannelTextTarget,
        onPending: (node) => node.classList.add("dt-nav-translating"),
        onStale: clearPendingChannelState,
        renderTranslation,
        clearTranslation,
        renderedSelector: ".dt-nav-translated, .dt-nav-translating",
        scanLogMessage: "channel scan found nodes",
        errorLogMessage: "channel translation failed"
      });
    }

    scan(root = document) {
      return this.runner.scan(root);
    }

    async translateNode(node) {
      return this.runner.translateTarget(node);
    }

    removeAllTranslations() {
      this.runner.removeAllTranslations();
    }

    invalidate() {
      this.runner.invalidate();
    }
  }

  function getChannelText(node) {
    return DiscordDomAdapter.getChannelName(node).text;
  }

  function hasChannelTextTarget(node) {
    return Boolean(DiscordDomAdapter.getChannelName(node).target);
  }

  function clearPendingChannelState(node, stateNode, signature, state) {
    if (state.isPending(stateNode, signature)) {
      node.classList.remove("dt-nav-translating");
    }
  }

  function renderTranslation(node, originalText, translated) {
    const textTarget = DiscordDomAdapter.getChannelName(node).target;
    if (!textTarget?.isConnected) {
      return false;
    }

    node.classList.remove("dt-nav-translated", "dt-nav-translating");
    node.classList.add("dt-nav-translated");
    if (node.dataset.dtNavOriginalAriaLabel === undefined) {
      node.dataset.dtNavOriginalAriaLabel = node.getAttribute("aria-label") || "";
    }
    const dndSource = getDndNameSource(node);
    if (dndSource && node.dataset.dtNavOriginalDndName === undefined) {
      node.dataset.dtNavOriginalDndName = dndSource.dataset.dndName || "";
    }
    node.dataset.dtNavItemId = DiscordDomAdapter.getChannelIdentity(node);
    node.dataset.dtNavSourceText = originalText;
    node.dataset.dtNavRenderedText = translated;
    removeChannelTitle(node);
    renderChannelAriaLabel(node, originalText, translated);
    renderDndName(node, translated);

    if (textTarget.dataset.dtNavTargetOriginalText === undefined) {
      textTarget.dataset.dtNavTargetOriginalText = textTarget.textContent || "";
    }
    removeChannelTitle(textTarget);
    textTarget.textContent = translated;
    return true;
  }

  function clearTranslation(node) {
    const renderedText = node.dataset.dtNavRenderedText || "";
    node.classList.remove("dt-nav-translated", "dt-nav-translating");
    delete node.dataset.dtNavSourceText;
    delete node.dataset.dtNavItemId;
    delete node.dataset.dtNavRenderedText;
    removeChannelTitle(node);
    if (node.dataset.dtNavOriginalAriaLabel !== undefined) {
      const originalAriaLabel = node.dataset.dtNavOriginalAriaLabel;
      if (originalAriaLabel) {
        node.setAttribute("aria-label", originalAriaLabel);
      } else {
        node.removeAttribute("aria-label");
      }
      delete node.dataset.dtNavOriginalAriaLabel;
    }
    restoreDndName(node);

    const targets = [];
    if (node.dataset.dtNavTargetOriginalText !== undefined) {
      targets.push(node);
    }
    targets.push(...node.querySelectorAll("[data-dt-nav-target-original-text]"));
    for (const target of targets) {
      if (!renderedText || target.textContent === renderedText) {
        target.textContent = target.dataset.dtNavTargetOriginalText;
      }
      removeChannelTitle(target);
      delete target.dataset.dtNavTargetOriginalText;
    }
  }

  function reconcileStoredChannelState(node) {
    if (!node.dataset.dtNavSourceText) {
      return;
    }

    if (node.dataset.dtNavItemId !== DiscordDomAdapter.getChannelIdentity(node)) {
      restoreDndName(node);
      if (node.dataset.dtNavOriginalAriaLabel !== undefined) {
        const originalAriaLabel = node.dataset.dtNavOriginalAriaLabel;
        if (originalAriaLabel) {
          node.setAttribute("aria-label", originalAriaLabel);
        } else {
          node.removeAttribute("aria-label");
        }
      }
      const targets = [];
      if (node.dataset.dtNavTargetOriginalText !== undefined) {
        targets.push(node);
      }
      targets.push(...node.querySelectorAll("[data-dt-nav-target-original-text]"));
      for (const target of targets) {
        delete target.dataset.dtNavTargetOriginalText;
      }
      delete node.dataset.dtNavSourceText;
      delete node.dataset.dtNavRenderedText;
      delete node.dataset.dtNavItemId;
      delete node.dataset.dtNavOriginalAriaLabel;
      delete node.dataset.dtNavOriginalDndName;
    }
  }

  function removeChannelTitle(node) {
    node?.removeAttribute?.("title");
  }

  function renderChannelAriaLabel(node, originalText, translated) {
    const current = node.getAttribute("aria-label") || "";
    if (!current) {
      return;
    }

    const next = current.includes(originalText) ?
      current.replace(originalText, translated) :
      translated;
    node.setAttribute("aria-label", next);
  }

  function renderDndName(node, translated) {
    const source = getDndNameSource(node);
    if (source?.dataset) {
      source.dataset.dndName = translated;
    }
  }

  function restoreDndName(node) {
    const source = getDndNameSource(node);
    if (!source?.dataset || node.dataset.dtNavOriginalDndName === undefined) {
      return;
    }

    const original = node.dataset.dtNavOriginalDndName;
    if (original) {
      source.dataset.dndName = original;
    } else {
      delete source.dataset.dndName;
    }
  }

  function getDndNameSource(node) {
    const source = node.closest?.("[data-dnd-name]");
    return source?.dataset ? source : null;
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    ChannelTranslator
  };
})(globalThis);
