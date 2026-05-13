(function initTranslationState(global) {
  class TranslationState {
    constructor() {
      this.rendered = new WeakMap();
      this.pending = new WeakMap();
      this.failed = new WeakMap();
      this.generation = 0;
    }

    getGeneration() {
      return this.generation;
    }

    isRendered(node, signature) {
      return this.rendered.get(node) === signature;
    }

    isPending(node, signature) {
      return this.pending.get(node) === signature;
    }

    canRequest(node, signature, retryDelayMs, now = Date.now()) {
      if (this.isRendered(node, signature) || this.isPending(node, signature)) {
        return false;
      }

      const failed = this.failed.get(node);
      return !(failed?.signature === signature && now - failed.time < retryDelayMs);
    }

    markPending(node, signature) {
      this.pending.set(node, signature);
    }

    clearPending(node, signature) {
      if (this.pending.get(node) === signature) {
        this.pending.delete(node);
        return true;
      }

      return false;
    }

    markRendered(node, signature) {
      this.rendered.set(node, signature);
    }

    clearRendered(node) {
      this.rendered.delete(node);
    }

    markFailed(node, signature, time = Date.now()) {
      this.failed.set(node, { signature, time });
      this.rendered.delete(node);
    }

    clearFailed(node) {
      this.failed.delete(node);
    }

    invalidate() {
      this.generation += 1;
      this.rendered = new WeakMap();
      this.pending = new WeakMap();
      this.failed = new WeakMap();
      return this.generation;
    }
  }

  function createTranslationState() {
    return new TranslationState();
  }

  function createTranslationSignature(text, targetLang, extra = null) {
    const signature = {
      text,
      targetLang
    };
    if (extra && typeof extra === "object") {
      Object.assign(signature, extra);
    }
    return JSON.stringify(signature);
  }

  function isExtensionContextUnavailableError(error) {
    return error?.name === "ExtensionContextUnavailableError";
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    createTranslationSignature,
    createTranslationState,
    isExtensionContextUnavailableError
  };
})(globalThis);
