(function initContentApp(global) {
  const {
    COMPOSER_SELECTOR,
    DEFAULT_SETTINGS,
    DiscordDomAdapter,
    Logger,
    ChannelTranslator,
    ComposerTranslator,
    ControlTranslator,
    HeaderTranslator,
    IncomingTranslator,
    sanitizeSettings,
    SettingsStore,
    ForumTranslator,
    TooltipTranslator,
    TranslatorClient
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("content");

  // Mutation batching.
  const MUTATION_FLUSH_DELAY_MS = 50;
  const MUTATION_SETTLE_SCAN_DELAY_MS = 900;
  const MUTATION_SETTLE_SCAN_MIN_INTERVAL_MS = 5000;
  const MUTATION_ROOT_LIMIT = 80;
  const MUTATION_KINDS = Object.freeze(["all", "messages", "channels", "headers", "tooltips", "forums", "controls"]);

  // Settings change groups.
  const INCOMING_TRANSLATION_SETTING_KEYS = Object.freeze([
    "enabled",
    "yourLanguage"
  ]);
  const SECONDARY_TRANSLATION_SETTING_KEYS = Object.freeze([
    "enabled",
    "yourLanguage",
    "forumTranslate",
    "channelTranslate",
    "controlTranslate"
  ]);
  const MESSAGE_DISPLAY_SETTING_KEYS = Object.freeze([
    "bilingual",
    "messageStyle"
  ]);
  const PASSIVE_SETTING_KEYS = Object.freeze([
    "contactLanguage"
  ]);

  class DiscordTranslatorContentApp {
    constructor() {
      this.settings = { ...DEFAULT_SETTINGS };
      this.manifest = chrome.runtime.getManifest();
      this.fullScanTimer = 0;
      this.mutationFlushTimer = 0;
      this.mutationSettleTimer = 0;
      this.mutationRoots = createMutationQueue();
      this.bootstrapTimers = [];
      this.currentUrl = location.href;
      this.lastMutationFlushLogAt = 0;
      this.lastMutationSettleScanAt = 0;
      this.settingsStore = new SettingsStore(chrome.storage.sync);
      this.storageListener = null;
      this.routeInterval = 0;
      this.visibilityChangeHandler = null;
      this.focusHandler = null;
      this.stopped = false;
      this.client = new TranslatorClient({
        onUnavailable: () => this.stop()
      });
      this.incoming = new IncomingTranslator(() => this.settings, this.client);
      this.forums = new ForumTranslator(() => this.settings, this.client);
      this.channels = new ChannelTranslator(() => this.settings, this.client);
      this.headers = new HeaderTranslator(() => this.settings, this.client);
      this.tooltips = new TooltipTranslator(() => this.settings, this.client);
      this.controls = new ControlTranslator(() => this.settings, this.client);
      this.composer = new ComposerTranslator(() => this.settings, this.client);
      this.scanGroups = this.createScanGroups();
      this.settingHandlers = this.createSettingHandlers();
    }

    async start() {
      try {
        this.settings = await this.settingsStore.load();
        Logger.configure({ debugEnabled: this.settings.debugLogging });
        logger.info("content app started", {
          name: this.manifest.name,
          version: this.manifest.version,
          enabled: this.settings.enabled,
          yourLanguage: this.settings.yourLanguage,
          contactLanguage: this.settings.contactLanguage
        });
        this.setupStorageListener();
        this.setupObserver();
        this.setupNavigationWatchers();
        this.composer.start();
        this.startBootstrapScans("startup");
      } catch (error) {
        logger.error("content app failed to start", { error });
      }
    }

    setupStorageListener() {
      this.storageListener = (changes, area) => {
        if (area !== "sync") {
          return;
        }

        const changedKeys = Object.keys(changes);
        const nextSettings = { ...this.settings };
        for (const [key, change] of Object.entries(changes)) {
          nextSettings[key] = change.newValue;
        }
        this.settings = sanitizeSettings(nextSettings);
        if (changedKeys.includes("debugLogging")) {
          Logger.configure({ debugEnabled: this.settings.debugLogging });
        }

        logger.info("settings changed", { keys: changedKeys });
        let handled = false;
        for (const handler of this.settingHandlers) {
          if (hasChangedSetting(changedKeys, handler.keys)) {
            handled = true;
            handler.run();
          }
        }
        if (!handled) {
          this.scheduleFullScan("settings");
        }
      };
      chrome.storage.onChanged.addListener(this.storageListener);
    }

    setupObserver() {
      this.observer = new MutationObserver((records) => this.handleMutations(records));
      this.observer.observe(document.documentElement, {
        childList: true,
        characterData: true,
        subtree: true
      });
      logger.info("mutation observer installed");
    }

    handleMutations(records) {
      let queued = 0;

      for (const record of records) {
        if (this.isOwnNode(record.target)) {
          continue;
        }

        if (record.type === "characterData") {
          if (this.queueMutationRoot(this.getMutationRoot(record.target))) {
            queued += 1;
          }
          continue;
        }

        for (const node of record.addedNodes) {
          const entry = this.getMutationRoot(node);
          if (entry?.kind === "composer") {
            if (this.queueMutationRoot(entry)) {
              queued += 1;
            }
            continue;
          }

          if (this.isOwnNode(node)) {
            continue;
          }
          if (this.queueMutationRoot(entry)) {
            queued += 1;
          }
        }
      }

      if (!queued) {
        return;
      }

      this.scheduleMutationFlush();
      this.scheduleMutationSettleScan();
    }

    isOwnNode(node) {
      const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      return Boolean(
        element?.closest?.(".dt-translation, .dt-reference-original, .dt-composer-panel") ||
        element?.closest?.(COMPOSER_SELECTOR)
      );
    }

    getMutationRoot(node) {
      const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      if (!element?.isConnected) {
        return null;
      }

      const composer = element.closest(COMPOSER_SELECTOR) ||
        (element.matches?.(COMPOSER_SELECTOR) ? element : null) ||
        element.querySelector?.(COMPOSER_SELECTOR);
      if (composer) {
        return { kind: "composer", root: composer };
      }

      const controlRoot = DiscordDomAdapter.closestControlRoot(element);
      if (controlRoot) {
        return { kind: "controls", root: controlRoot };
      }

      const tooltipRoot = DiscordDomAdapter.closestTooltipRoot(element);
      if (tooltipRoot) {
        return { kind: "tooltips", root: tooltipRoot };
      }

      const headerRoot = DiscordDomAdapter.closestHeaderRoot(element);
      if (headerRoot) {
        return { kind: "headers", root: headerRoot };
      }

      const forumRoot = DiscordDomAdapter.closestForumRoot(element);
      if (forumRoot) {
        return { kind: "forums", root: forumRoot };
      }

      const messageRoot = DiscordDomAdapter.closestMessageRoot(element);
      if (messageRoot) {
        return { kind: "messages", root: messageRoot };
      }

      const channelRoot = DiscordDomAdapter.closestChannelRoot(element);
      if (channelRoot) {
        return { kind: "channels", root: channelRoot };
      }

      return null;
    }

    queueMutationRoot(entry) {
      if (!entry?.root && entry?.kind !== "composer") {
        return false;
      }

      if (entry?.kind === "composer") {
        this.mutationRoots.composer = true;
        return true;
      }

      const { kind, root } = entry;
      if (!root || (root !== document && !root.isConnected)) {
        return false;
      }

      if (this.mutationRoots.all.has(document)) {
        return true;
      }

      const bucket = this.mutationRoots[kind] || this.mutationRoots.all;
      bucket.add(root);
      if (getMutationQueueSize(this.mutationRoots) > MUTATION_ROOT_LIMIT) {
        this.mutationRoots = createMutationQueue();
        this.mutationRoots.all.add(document);
      }
      return true;
    }

    scheduleMutationFlush() {
      if (this.mutationFlushTimer) {
        return;
      }

      this.mutationFlushTimer = window.setTimeout(
        () => this.flushMutationQueue(),
        MUTATION_FLUSH_DELAY_MS
      );
    }

    flushMutationQueue() {
      this.mutationFlushTimer = 0;

      const queue = this.mutationRoots;
      this.mutationRoots = createMutationQueue();
      if (!getMutationQueueSize(queue) && !queue.composer) {
        return;
      }

      let count = 0;
      count += this.scanQueuedRoots(queue);
      if (queue.composer) {
        this.composer.installAll();
      }

      const now = Date.now();
      if (now - this.lastMutationFlushLogAt > 2000) {
        this.lastMutationFlushLogAt = now;
        logger.info("mutation scan completed", {
          roots: getMutationQueueSize(queue),
          count
        });
      }

      if (getMutationQueueSize(this.mutationRoots) || this.mutationRoots.composer) {
        this.scheduleMutationFlush();
      }
    }

    scheduleMutationSettleScan() {
      const now = Date.now();
      if (now - this.lastMutationSettleScanAt < MUTATION_SETTLE_SCAN_MIN_INTERVAL_MS) {
        return;
      }

      window.clearTimeout(this.mutationSettleTimer);
      this.mutationSettleTimer = window.setTimeout(
        () => {
          this.lastMutationSettleScanAt = Date.now();
          this.runFullScan("mutation-settle");
        },
        MUTATION_SETTLE_SCAN_DELAY_MS
      );
    }

    setupNavigationWatchers() {
      this.routeInterval = window.setInterval(() => {
        if (location.href === this.currentUrl) {
          return;
        }

        this.currentUrl = location.href;
        logger.info("discord route changed", { page: getSafeRoute(this.currentUrl) });
        this.startBootstrapScans("route");
      }, 1000);

      this.visibilityChangeHandler = () => {
        if (document.visibilityState === "visible") {
          this.scheduleFullScan("visible", 150);
        }
      };
      document.addEventListener("visibilitychange", this.visibilityChangeHandler);

      this.focusHandler = () => {
        this.scheduleFullScan("focus", 150);
      };
      window.addEventListener("focus", this.focusHandler);
    }

    startBootstrapScans(reason) {
      for (const timer of this.bootstrapTimers) {
        window.clearTimeout(timer);
      }

      this.bootstrapTimers = [0, 500, 1500, 3000, 6000, 10000, 15000].map((delay) => {
        return window.setTimeout(() => this.runFullScan(`${reason}-${delay}ms`), delay);
      });
    }

    scheduleFullScan(reason, delay = 300) {
      window.clearTimeout(this.fullScanTimer);
      this.fullScanTimer = window.setTimeout(() => this.runFullScan(reason), delay);
    }

    runFullScan(reason) {
      if (this.stopped) {
        return;
      }

      const count = this.scanGroup("all");
      this.composer.installAll();
      logger.info("full scan completed", { reason, count });
    }

    createScanGroups() {
      return {
        all: [this.incoming, this.forums, this.channels, this.headers, this.tooltips, this.controls],
        messages: [this.incoming],
        channels: [this.channels],
        headers: [this.headers],
        tooltips: [this.tooltips],
        forums: [this.forums],
        controls: [this.incoming, this.controls]
      };
    }

    createSettingHandlers() {
      return [
        {
          keys: INCOMING_TRANSLATION_SETTING_KEYS,
          run: () => this.incoming.invalidate()
        },
        {
          keys: SECONDARY_TRANSLATION_SETTING_KEYS,
          run: () => {
            for (const translator of [this.forums, this.channels, this.headers, this.tooltips, this.controls]) {
              translator.invalidate();
            }
          }
        },
        {
          keys: MESSAGE_DISPLAY_SETTING_KEYS,
          run: () => this.incoming.syncMessageDisplayAll()
        },
        {
          keys: PASSIVE_SETTING_KEYS,
          run: () => undefined
        }
      ];
    }

    scanQueuedRoots(queue) {
      let count = 0;
      for (const kind of MUTATION_KINDS) {
        for (const root of queue[kind]) {
          count += this.scanGroup(kind, root);
        }
      }
      return count;
    }

    scanGroup(kind, root = document) {
      return (this.scanGroups[kind] || [])
        .reduce((count, translator) => count + translator.scan(root), 0);
    }

    stop() {
      if (this.stopped) {
        return;
      }

      this.stopped = true;
      this.observer?.disconnect();
      if (this.storageListener) {
        try {
          chrome.storage.onChanged.removeListener(this.storageListener);
        } catch {
          // The extension context can already be invalidated during teardown.
        }
      }
      window.clearTimeout(this.fullScanTimer);
      window.clearTimeout(this.mutationFlushTimer);
      window.clearTimeout(this.mutationSettleTimer);
      window.clearInterval(this.routeInterval);
      for (const timer of this.bootstrapTimers) {
        window.clearTimeout(timer);
      }
      if (this.visibilityChangeHandler) {
        document.removeEventListener("visibilitychange", this.visibilityChangeHandler);
      }
      if (this.focusHandler) {
        window.removeEventListener("focus", this.focusHandler);
      }
      this.incoming.stop?.();
      this.composer.stop();
      logger.warn("content app stopped");
    }
  }

  function getSafeRoute(value) {
    try {
      const url = new URL(value);
      return url.pathname.replace(/\/\d{8,}/g, "/:id");
    } catch {
      return "";
    }
  }

  function createMutationQueue() {
    return {
      all: new Set(),
      messages: new Set(),
      channels: new Set(),
      headers: new Set(),
      tooltips: new Set(),
      forums: new Set(),
      controls: new Set(),
      composer: false
    };
  }

  function getMutationQueueSize(queue) {
    return MUTATION_KINDS.reduce((sum, kind) => sum + queue[kind].size, 0);
  }

  function hasChangedSetting(changedKeys, settingKeys) {
    return changedKeys.some((key) => settingKeys.includes(key));
  }

  global.DiscordTranslator.contentApp?.stop?.();
  global.DiscordTranslator.contentApp = new DiscordTranslatorContentApp();
  global.DiscordTranslator.contentApp.start();
})(globalThis);
