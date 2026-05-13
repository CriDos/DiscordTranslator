(function initPopup(global) {
  const {
    Logger,
    SettingsStore,
    fillLanguageSelect,
    fillMessageStyleSelect,
    i18nMessage
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("popup");

  class PopupController {
    constructor() {
      this.store = new SettingsStore(chrome.storage.sync);
      this.manifest = chrome.runtime.getManifest();
      this.controls = {
        enabled: requiredElement("#enabled"),
        yourLanguage: requiredElement("#yourLanguage"),
        contactLanguage: requiredElement("#contactLanguage"),
        bilingual: requiredElement("#bilingual"),
        messageStyle: requiredElement("#messageStyle"),
        forumTranslate: requiredElement("#forumTranslate"),
        channelTranslate: requiredElement("#channelTranslate"),
        controlTranslate: requiredElement("#controlTranslate"),
        debugLogging: requiredElement("#debugLogging")
      };
      this.popupKeys = Object.keys(this.controls);
      this.status = requiredElement("#status");
      this.resetButton = requiredElement("#reset");
      this.statusTimer = 0;
      this.saveChain = Promise.resolve();
    }

    async start() {
      this.localizeDocument();
      this.renderVersion();
      this.setControlsDisabled(true);
      fillLanguageSelect(this.controls.yourLanguage, false);
      fillLanguageSelect(this.controls.contactLanguage, false);
      fillMessageStyleSelect(this.controls.messageStyle);

      try {
        const settings = await this.store.load();
        Logger.configure({ debugEnabled: settings.debugLogging });
        logger.info("popup loaded", {
          enabled: settings.enabled,
          yourLanguage: settings.yourLanguage,
          contactLanguage: settings.contactLanguage,
          messageStyle: settings.messageStyle,
          debugLogging: settings.debugLogging
        });
        for (const [key, control] of Object.entries(this.controls)) {
          this.setControlValue(control, settings[key]);
          control.addEventListener("change", () => this.queueSave());
        }
        this.setControlsDisabled(false);
      } catch (error) {
        this.showStatus(this.errorMessage(error), true);
      }

      this.resetButton.addEventListener("click", () => this.reset());

    }

    queueSave() {
      this.saveChain = this.saveChain
        .catch(() => undefined)
        .then(() => this.save());
    }

    async save() {
      const next = {};
      for (const key of this.popupKeys) {
        const control = this.controls[key];
        next[key] = control.type === "checkbox" ? control.checked : control.value;
      }

      try {
        await this.store.save(next);
        Logger.configure({ debugEnabled: Boolean(next.debugLogging) });
        logger.info("popup settings saved", {
          enabled: next.enabled,
          yourLanguage: next.yourLanguage,
          contactLanguage: next.contactLanguage,
          bilingual: next.bilingual,
          messageStyle: next.messageStyle,
          forumTranslate: next.forumTranslate,
          channelTranslate: next.channelTranslate,
          controlTranslate: next.controlTranslate,
          debugLogging: next.debugLogging
        });
        this.showStatus(i18nMessage("savedStatus", null, "Saved"));
      } catch (error) {
        logger.error("popup settings save failed", { error });
        this.showStatus(this.errorMessage(error), true);
      }
    }

    async reset() {
      this.setControlsDisabled(true);
      this.saveChain = this.saveChain
        .catch(() => undefined)
        .then(() => this.store.reset());

      try {
        await this.saveChain;
        const settings = await this.store.load();
        Logger.configure({ debugEnabled: settings.debugLogging });
        for (const [key, control] of Object.entries(this.controls)) {
          this.setControlValue(control, settings[key]);
        }
        logger.info("popup settings reset");
        this.showStatus(i18nMessage("resetStatus", null, "Reset"));
      } catch (error) {
        logger.error("popup settings reset failed", { error });
        this.showStatus(this.errorMessage(error), true);
      } finally {
        this.setControlsDisabled(false);
      }
    }

    setControlValue(control, value) {
      if (control.type === "checkbox") {
        control.checked = Boolean(value);
      } else {
        control.value = value;
      }
    }

    setControlsDisabled(disabled) {
      for (const control of Object.values(this.controls)) {
        control.disabled = disabled;
      }
      this.resetButton.disabled = disabled;
    }

    localizeDocument() {
      document.documentElement.lang = chrome.i18n.getUILanguage?.() || "en";
      for (const node of document.querySelectorAll("[data-i18n]")) {
        node.textContent = i18nMessage(node.dataset.i18n, null, node.textContent);
      }
      for (const node of document.querySelectorAll("[data-i18n-aria-label]")) {
        node.setAttribute(
          "aria-label",
          i18nMessage(node.dataset.i18nAriaLabel, null, node.getAttribute("aria-label") || "")
        );
      }
    }

    renderVersion() {
      const versionNode = document.querySelector("#appVersion");
      if (!versionNode) {
        return;
      }

      versionNode.textContent = `v${this.manifest.version}`;
      versionNode.title = this.manifest.version;
    }

    showStatus(text, isError = false) {
      window.clearTimeout(this.statusTimer);
      this.status.textContent = text;
      this.status.classList.toggle("is-error", isError);
      if (!isError) {
        this.statusTimer = window.setTimeout(() => {
          this.status.textContent = "";
          this.status.classList.remove("is-error");
        }, 1400);
      }
    }

    errorMessage(error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  function requiredElement(selector) {
    const element = document.querySelector(selector);
    if (!element) {
      throw new Error(`Missing popup element: ${selector}`);
    }
    return element;
  }

  new PopupController().start();
})(globalThis);
