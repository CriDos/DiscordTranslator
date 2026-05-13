(function initDiscordDomAdapter(global) {
  const { normalizeText, shouldTranslateText } = global.DiscordTranslator;

  // Message roots.
  const MESSAGE_ITEM_SELECTOR = [
    "li[id^='chat-messages-']",
    "[class*='messageListItem']",
    "[class*='message_']"
  ].join(",");

  // Channel roots and labels.
  const CHANNEL_ITEM_SELECTOR = "[data-list-item-id^='channels___']";
  const CHANNEL_LIST_ROOT_SELECTOR = [
    CHANNEL_ITEM_SELECTOR,
    "[class*='sidebar']",
    "[class*='containerDefault']",
    "[data-list-id*='channels']"
  ].join(",");
  const CHANNEL_TEXT_TARGET_SELECTOR = [
    "[data-dt-nav-target-original-text]",
    "[class*='name']",
    "[class*='channelName']",
    "[class*='overflow']",
    "span",
    "div"
  ];
  const CHANNEL_INDEX_ITEM_PATTERN = /^channels___channels-/;
  const CHANNEL_ARIA_SUFFIX_PATTERN = /\s*(?:\([^)]*\)|,\s*[^,]*)+$/;
  const CHANNEL_TARGET_CLASS_PATTERN = /name|channelName|overflow/i;

  // Message component controls.
  const MESSAGE_ACCESSORY_SELECTOR = "[id^='message-accessories-']";
  const CONTROL_SELECTOR = [
    "button",
    "[role='button'][aria-haspopup='listbox']",
    "[role='button'][class*='select']"
  ].join(",");
  const CONTROL_TEXT_TARGET_SELECTOR = [
    "[data-dt-control-target-original-text]",
    "[class*='label']",
    "[class*='placeholder']",
    "[class*='content']",
    "span",
    "div"
  ].join(",");
  const EXCLUDED_CONTROL_SELECTOR = [
    ".dt-composer-button",
    "[class*='reaction']",
    "[class*='username']",
    "[class*='chiplet']",
    "[class*='avatar']",
    "[class*='timestamp']",
    "[class*='emoji']"
  ].join(",");
  const CONTROL_TARGET_CLASS_PATTERN = /label|placeholder|content/i;

  // Forum post cards and titles.
  const FORUM_ROOT_SELECTOR = [
    "[class*='grid']",
    "[class*='chatContent']",
    "[class*='content']"
  ].join(",");
  const FORUM_CARD_SELECTOR = [
    "li[class*='card'][class*='mainCard']",
    "[class*='card'][class*='mainCard']:not([data-list-item-id])",
    "[class*='container'][class*='card'][class*='mainCard']",
    "[role='article']",
    "article"
  ].join(",");
  const FORUM_TITLE_SELECTOR = [
    "[data-dt-forum-target-original-text]",
    "h3[class*='title']",
    "h3[class*='heading']",
    "[class*='postTitleText']",
    "[class*='threadTitle']",
    "[class*='postTitle']",
    "[class*='title']",
    "[class*='heading']",
    "h1",
    "h2",
    "h3"
  ].join(",");
  const ACTIVE_FORUM_TITLE_SELECTOR = [
    "[data-dt-forum-target-original-text]",
    "[class*='titleWrapper'] h1",
    "[class*='titleWrapper'] h2",
    "[class*='titleWrapper'] h3",
    "h1",
    "h2",
    "h3"
  ].join(",");
  const ACTIVE_FORUM_ROUTE_PATTERN = /\/channels\/\d+\/\d+\/threads\/\d+/;
  const FORUM_TITLE_CLASS_PATTERN = /postTitle|threadTitle|title|heading/i;
  const NON_TITLE_CLASS_PATTERN = /metadata|messageCount|replyCount|created|timestamp|sort|rules|view/i;
  const NON_TITLE_TAG_PATTERN = /^(button|svg|path)$/i;

  // Header titles and topics.
  const HEADER_ROOT_SELECTOR = [
    "section[class*='title'][class*='container']",
    "[class*='subtitleContainer'] > section[class*='title']"
  ].join(",");
  const HEADER_ELEMENT_TARGET_SELECTOR = [
    "[data-dt-header-original-text]",
    "[class*='titleWrapper'] h1",
    "h1[class*='title']",
    "[class*='topic'] > span:not([class*='channelMention']):not([class*='channelWithIcon']):not([class*='nowrap']):not([class*='name'])",
    "[class*='topic'] [class*='name']"
  ].join(",");
  const HEADER_TOPIC_SELECTOR = "[class*='topic']";

  // Discord renders hover hints in portal nodes with hashed tooltip classes.
  const TOOLTIP_ROOT_SELECTOR = [
    "[role='tooltip']",
    "[class*='tooltip_']",
    "[class*='tooltipContent']"
  ].join(",");
  const TOOLTIP_CONTENT_SELECTOR = [
    "[class*='tooltipContent']",
    "[role='tooltip']"
  ].join(",");

  // Generic text target scoring.
  const EXCLUDED_TARGET_CONTAINER_SELECTOR = "[class*='badge'], [class*='count'], [class*='icon']";

  function asElement(node) {
    return node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement || null;
  }

  function isVisibleElement(element) {
    if (!element?.isConnected) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }

    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
  }

  function closestMessageRoot(node) {
    const element = asElement(node);
    if (!element?.isConnected) {
      return null;
    }

    return element.closest(global.DiscordTranslator.MESSAGE_SELECTOR) ||
      element.closest(MESSAGE_ITEM_SELECTOR) ||
      (element.matches?.(MESSAGE_ITEM_SELECTOR) || element.querySelector?.(global.DiscordTranslator.MESSAGE_SELECTOR) ? element : null);
  }

  function closestChannelRoot(node) {
    return asElement(node)?.closest(CHANNEL_LIST_ROOT_SELECTOR) || null;
  }

  function closestForumRoot(node) {
    return asElement(node)?.closest(FORUM_CARD_SELECTOR) ||
      asElement(node)?.closest(FORUM_ROOT_SELECTOR) ||
      null;
  }

  function closestControlRoot(node) {
    return asElement(node)?.closest(MESSAGE_ACCESSORY_SELECTOR) || null;
  }

  function closestHeaderRoot(node) {
    return asElement(node)?.closest(HEADER_ROOT_SELECTOR) || null;
  }

  function closestTooltipRoot(node) {
    const element = asElement(node);
    if (!element?.isConnected) {
      return null;
    }

    return element.closest?.(TOOLTIP_ROOT_SELECTOR) ||
      (element.matches?.(TOOLTIP_ROOT_SELECTOR) ? element : null) ||
      element.querySelector?.(TOOLTIP_ROOT_SELECTOR) ||
      null;
  }

  function findChannelItems(root) {
    const scope = root === document ? document.body || document.documentElement : root;
    if (!scope || scope.nodeType !== Node.ELEMENT_NODE) {
      return [];
    }

    const nodes = [];
    if (scope.matches(CHANNEL_ITEM_SELECTOR) && isLikelyChannelItem(scope)) {
      nodes.push(scope);
    }
    for (const node of scope.querySelectorAll(CHANNEL_ITEM_SELECTOR)) {
      if (isLikelyChannelItem(node)) {
        nodes.push(node);
      }
    }

    return [...new Set(nodes)];
  }

  function isLikelyChannelItem(node) {
    const itemId = getChannelIdentity(node);
    if (!itemId.startsWith("channels___") || CHANNEL_INDEX_ITEM_PATTERN.test(itemId) || !isVisibleElement(node)) {
      return false;
    }

    const channelName = getChannelName(node);
    return Boolean(channelName.target && isVisibleElement(channelName.target)) &&
      channelName.text.length <= 90 &&
      shouldTranslateText(channelName.text);
  }

  function getChannelIdentity(node) {
    return node.getAttribute("data-list-item-id") || "";
  }

  function getChannelText(node) {
    return getChannelName(node).text;
  }

  function getChannelName(node) {
    if (node.dataset.dtNavSourceText) {
      return {
        text: node.dataset.dtNavSourceText,
        target: findChannelTextTarget(node),
        confidence: 1,
        reason: "stored"
      };
    }

    const target = findChannelTextTarget(node);
    const targetText = normalizeText(target?.dataset.dtNavTargetOriginalText || target?.textContent || "");
    if (targetText && targetText.length <= 90) {
      return {
        text: targetText,
        target,
        confidence: target?.dataset.dtNavConfidence || 0.8,
        reason: "target"
      };
    }

    const label = cleanChannelAriaLabel(node.getAttribute("aria-label") || "");
    if (label && label.length <= 90) {
      return {
        text: label,
        target,
        confidence: 0.55,
        reason: "aria-label"
      };
    }

    return {
      text: normalizeText(global.DiscordTranslator.getCleanText(node)
        .replace(/\s+#\s*/g, " ")
        .replace(/\s+/g, " ")),
      target,
      confidence: 0.35,
      reason: "fallback-text"
    };
  }

  function findChannelTextTarget(node) {
    return chooseTextTarget(node, CHANNEL_TEXT_TARGET_SELECTOR, {
      storedAttribute: "dtNavTargetOriginalText",
      maxLength: 90,
      classPattern: CHANNEL_TARGET_CLASS_PATTERN,
      allowAriaHidden: true,
      rejectRoot: true,
      rejectNumeric: true
    });
  }

  function cleanChannelAriaLabel(value) {
    return normalizeText(String(value || "")
      .replace(CHANNEL_ARIA_SUFFIX_PATTERN, "")
      .replace(/\s+/g, " "));
  }

  function findControlNodes(root) {
    const scope = root === document ? document.body || document.documentElement : root;
    if (!scope || scope.nodeType !== Node.ELEMENT_NODE) {
      return [];
    }

    const controls = [];
    if (scope.matches(CONTROL_SELECTOR) && isLikelyMessageControl(scope)) {
      controls.push(scope);
    }
    for (const control of scope.querySelectorAll(CONTROL_SELECTOR)) {
      if (isLikelyMessageControl(control)) {
        controls.push(control);
      }
    }

    return [...new Set(controls)];
  }

  function isLikelyMessageControl(control) {
    if (!control.isConnected ||
      control.closest(".dt-translation, .dt-composer-panel") ||
      !control.closest(MESSAGE_ACCESSORY_SELECTOR) ||
      control.closest(EXCLUDED_CONTROL_SELECTOR) ||
      !isVisibleElement(control)) {
      return false;
    }

    const { text, target } = getControlText(control);
    return Boolean(target) &&
      text.length <= 80 &&
      !text.includes("\n") &&
      !/^\d+$/.test(text) &&
      shouldTranslateText(text);
  }

  function getControlText(control) {
    if (control.dataset.dtControlSourceText) {
      return {
        text: control.dataset.dtControlSourceText,
        target: findControlTextTarget(control)
      };
    }

    const target = findControlTextTarget(control);
    return {
      text: normalizeText(target?.dataset.dtControlTargetOriginalText || target?.textContent || ""),
      target
    };
  }

  function findControlTextTarget(control) {
    return chooseTextTarget(control, CONTROL_TEXT_TARGET_SELECTOR.split(","), {
      storedAttribute: "dtControlTargetOriginalText",
      maxLength: 80,
      classPattern: CONTROL_TARGET_CLASS_PATTERN,
      allowAriaHidden: false,
      rejectRoot: false,
      rejectNumeric: false
    });
  }

  function findForumTitleNodes(root) {
    const scope = root === document ? document.body || document.documentElement : root;
    if (!scope || scope.nodeType !== Node.ELEMENT_NODE) {
      return [];
    }

    const roots = [];
    if (scope.matches(FORUM_ROOT_SELECTOR)) {
      roots.push(scope);
    }
    roots.push(...scope.querySelectorAll(FORUM_ROOT_SELECTOR));

    const cards = [];
    if (scope.matches(FORUM_CARD_SELECTOR)) {
      cards.push(scope);
    }
    for (const item of roots.length ? roots : [scope]) {
      cards.push(...item.querySelectorAll(FORUM_CARD_SELECTOR));
    }

    const titles = [];
    for (const card of [...new Set(cards)].filter(isUsableForumCard)) {
      const title = findBestForumTitle(card);
      if (title) {
        titles.push(title);
      }
    }
    titles.push(...findActiveForumTitleNodes(scope));

    return [...new Set(titles)];
  }

  function findHeaderTargets(root) {
    const scope = root === document ? document.body || document.documentElement : root;
    if (!scope || scope.nodeType !== Node.ELEMENT_NODE) {
      return [];
    }

    const headers = [];
    if (scope.matches(HEADER_ROOT_SELECTOR)) {
      headers.push(scope);
    }
    headers.push(...scope.querySelectorAll(HEADER_ROOT_SELECTOR));

    const targets = [];
    for (const header of [...new Set(headers)]) {
      for (const node of header.querySelectorAll(HEADER_ELEMENT_TARGET_SELECTOR)) {
        targets.push({ type: "element", node });
      }
      for (const topic of header.querySelectorAll(HEADER_TOPIC_SELECTOR)) {
        for (const child of topic.childNodes) {
          if (child.nodeType === Node.TEXT_NODE && normalizeText(child.nodeValue || "")) {
            targets.push({ type: "text", node: child });
          }
        }
      }
    }

    return uniqueTargets(targets);
  }

  function findTooltipTargets(root, isUsableTarget) {
    const scope = root === document ? document.body || document.documentElement : root;
    if (!scope || scope.nodeType !== Node.ELEMENT_NODE) {
      return [];
    }

    const tooltips = [];
    if (scope.matches(TOOLTIP_ROOT_SELECTOR)) {
      tooltips.push(scope);
    }
    tooltips.push(...scope.querySelectorAll(TOOLTIP_ROOT_SELECTOR));

    const targets = [];
    for (const tooltip of [...new Set(tooltips)]) {
      const contentTargets = [...tooltip.querySelectorAll(TOOLTIP_CONTENT_SELECTOR)]
        .filter(isUsableTarget);
      if (contentTargets.length) {
        targets.push(...contentTargets);
        continue;
      }

      const leafTargets = [...tooltip.querySelectorAll("*")]
        .filter((node) => !node.children.length && isUsableTarget(node));
      if (leafTargets.length) {
        targets.push(...leafTargets);
      } else if (isUsableTarget(tooltip)) {
        targets.push(tooltip);
      }
    }

    return [...new Set(targets)];
  }

  function findActiveForumTitleNodes(root) {
    if (!ACTIVE_FORUM_ROUTE_PATTERN.test(location.pathname)) {
      return [];
    }

    const scope = root === document ? document.body || document.documentElement : root;
    const candidates = [];
    if (scope.matches?.(ACTIVE_FORUM_TITLE_SELECTOR)) {
      candidates.push(scope);
    }
    candidates.push(...scope.querySelectorAll(ACTIVE_FORUM_TITLE_SELECTOR));

    return candidates.filter(isUsableActiveForumTitle);
  }

  function isUsableForumCard(card) {
    if (!card.isConnected || card.dataset.listItemId) {
      return false;
    }

    const rect = card.getBoundingClientRect();
    if (rect.width < 240 || rect.height < 100) {
      return false;
    }

    return Boolean(card.querySelector("[class*='postBody'], [class*='postTitle'], [class*='threadTitle'], h3"));
  }

  function findBestForumTitle(card) {
    const candidates = [...card.querySelectorAll(FORUM_TITLE_SELECTOR)]
      .filter(isUsableForumTitle);

    const scored = candidates.map((candidate) => {
      const text = getForumTitleText(candidate);
      const tag = candidate.tagName.toLowerCase();
      const className = String(candidate.className || "");
      const hasTitleClass = FORUM_TITLE_CLASS_PATTERN.test(className);
      const heading = /^h[1-3]$/.test(tag);
      const stored = candidate.dataset.dtForumTargetOriginalText !== undefined;
      const score =
        (stored ? 0 : 0) +
        (heading ? 0 : 4) +
        (hasTitleClass ? 0 : 3) +
        (candidate.children.length ? 2 : 0) +
        Math.min(text.length, 80) / 100;
      return [score, candidate];
    });

    scored.sort((left, right) => left[0] - right[0]);
    return scored[0]?.[1] || null;
  }

  function isUsableForumTitle(candidate) {
    if (!candidate.isConnected ||
      candidate.closest(".dt-translation, .dt-composer-panel")) {
      return false;
    }

    const text = getForumTitleText(candidate);
    const className = String(candidate.className || "");
    if (!text ||
      text.length > 100 ||
      !shouldTranslateText(text) ||
      NON_TITLE_TAG_PATTERN.test(candidate.tagName) ||
      NON_TITLE_CLASS_PATTERN.test(className)) {
      return false;
    }

    const rect = candidate.getBoundingClientRect();
    return rect.width > 20 && rect.height > 8;
  }

  function isUsableActiveForumTitle(candidate) {
    if (!isUsableForumTitle(candidate) || !candidate.closest("[class*='titleWrapper']")) {
      return false;
    }

    return true;
  }

  function getForumTitleText(title) {
    return normalizeText(title.dataset.dtForumTargetOriginalText || title.textContent || "");
  }

  function chooseTextTarget(root, selectors, options) {
    const selector = Array.isArray(selectors) ? selectors.join(",") : selectors;
    const candidates = [root, ...root.querySelectorAll(selector)]
      .filter((candidate) => candidate.nodeType === Node.ELEMENT_NODE)
      .filter((candidate) => !candidate.closest(".dt-translation, .dt-composer-panel"))
      .filter((candidate) => options.allowAriaHidden || candidate.getAttribute("aria-hidden") !== "true");

    const scored = [];
    for (const candidate of candidates) {
      const text = normalizeText(candidate.dataset[options.storedAttribute] || candidate.textContent || "");
      if (!text || text.length > options.maxLength || text.includes("\n")) {
        continue;
      }

      const isLeaf = !candidate.children.length;
      const hasStoredOriginal = candidate.dataset[options.storedAttribute] !== undefined;
      const className = String(candidate.className || "");
      if (candidate === root && options.rejectRoot && !hasStoredOriginal) {
        continue;
      }
      if (candidate === root && !isLeaf && !hasStoredOriginal) {
        continue;
      }
      if (options.rejectNumeric && /^\d+$/.test(text)) {
        continue;
      }
      if (candidate.matches(EXCLUDED_TARGET_CONTAINER_SELECTOR) && !hasStoredOriginal) {
        continue;
      }

      const looksNamed = options.classPattern.test(className);
      const score = hasStoredOriginal ? 0 :
        looksNamed && isLeaf ? 1 :
          looksNamed ? 2 :
            isLeaf ? 3 : 5;
      scored.push([score, text.length, candidate]);
    }

    scored.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
    return scored[0]?.[2] || null;
  }

  function uniqueTargets(targets) {
    const seen = new Set();
    const result = [];
    for (const target of targets) {
      if (seen.has(target.node)) {
        continue;
      }
      seen.add(target.node);
      result.push(target);
    }
    return result;
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    DiscordDomAdapter: {
      MESSAGE_ITEM_SELECTOR,
      CHANNEL_LIST_ROOT_SELECTOR,
      MESSAGE_ACCESSORY_SELECTOR,
      FORUM_ROOT_SELECTOR,
      FORUM_CARD_SELECTOR,
      closestMessageRoot,
      closestChannelRoot,
      closestControlRoot,
      closestForumRoot,
      closestHeaderRoot,
      findChannelItems,
      closestTooltipRoot,
      getChannelIdentity,
      getChannelName,
      getChannelText,
      findControlNodes,
      getControlText,
      findHeaderTargets,
      findForumTitleNodes,
      findTooltipTargets,
      getForumTitleText,
      isVisibleElement
    }
  };
})(globalThis);
