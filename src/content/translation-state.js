(function initTranslationState(global) {
  class TranslationState {
    constructor() {
      this.rendered = new WeakMap();
      this.pending = new WeakMap();
      this.failed = new WeakMap();
      this.cachedBySignature = new Map();
      this.pendingBySignature = new Map();
      this.failedBySignature = new Map();
      this.generation = 0;
      this.nextPendingId = 0;
    }

    getGeneration() {
      return this.generation;
    }

    isRendered(node, signature) {
      return this.rendered.get(node) === signature;
    }

    isPending(node, signatureOrToken) {
      const entry = this.pending.get(node);
      if (!entry) {
        return false;
      }

      if (isPendingToken(signatureOrToken)) {
        return entry.id === signatureOrToken.id &&
          entry.generation === signatureOrToken.generation &&
          entry.signature === signatureOrToken.signature;
      }

      return entry.generation === this.generation && entry.signature === signatureOrToken;
    }

    canRequest(node, signature, retryDelayMs, now = Date.now()) {
      if (this.isRendered(node, signature) || this.isPending(node, signature)) {
        return false;
      }

      const failed = this.failed.get(node);
      if (failed && failed.generation !== this.generation) {
        this.failed.delete(node);
        return true;
      }
      return !(failed?.signature === signature && now - failed.time < retryDelayMs);
    }

    markPending(node, signature) {
      const entry = {
        id: ++this.nextPendingId,
        signature,
        generation: this.generation
      };
      this.pending.set(node, entry);
      return entry;
    }

    clearPending(node, signatureOrToken) {
      if (this.isPending(node, signatureOrToken)) {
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

    markFailed(node, signatureOrToken, time = Date.now()) {
      const signature = getPendingSignature(signatureOrToken);
      if (isPendingToken(signatureOrToken) &&
        (signatureOrToken.generation !== this.generation || !this.isPending(node, signatureOrToken))) {
        return false;
      }

      this.failed.set(node, { signature, time, generation: this.generation });
      this.rendered.delete(node);
      return true;
    }

    clearFailed(node) {
      this.failed.delete(node);
    }

    getCachedSignature(signature) {
      if (!this.cachedBySignature.has(signature)) {
        return null;
      }

      const value = this.cachedBySignature.get(signature);
      this.cachedBySignature.delete(signature);
      this.cachedBySignature.set(signature, value);
      return value;
    }

    hasCachedSignature(signature) {
      return this.cachedBySignature.has(signature);
    }

    setCachedSignature(signature, value) {
      this.cachedBySignature.set(signature, value);
      while (this.cachedBySignature.size > 500) {
        this.cachedBySignature.delete(this.cachedBySignature.keys().next().value);
      }
    }

    getPendingSignature(signature) {
      return this.pendingBySignature.get(signature) || null;
    }

    hasPendingSignature(signature) {
      return this.pendingBySignature.has(signature);
    }

    setPendingSignature(signature, promise) {
      this.pendingBySignature.set(signature, promise);
    }

    clearPendingSignature(signature, promise) {
      if (this.pendingBySignature.get(signature) === promise) {
        this.pendingBySignature.delete(signature);
      }
    }

    canStartSignature(signature, retryDelayMs, now = Date.now()) {
      if (this.pendingBySignature.has(signature) || this.cachedBySignature.has(signature)) {
        return true;
      }

      const failed = this.failedBySignature.get(signature);
      if (!failed) {
        return true;
      }

      if (now - failed.time >= retryDelayMs) {
        this.failedBySignature.delete(signature);
        return true;
      }

      return false;
    }

    markSignatureFailed(signature, time = Date.now()) {
      this.failedBySignature.set(signature, { time });
      while (this.failedBySignature.size > 500) {
        this.failedBySignature.delete(this.failedBySignature.keys().next().value);
      }
    }

    clearSignatureFailed(signature) {
      this.failedBySignature.delete(signature);
    }

    invalidate() {
      this.generation += 1;
      this.rendered = new WeakMap();
      this.pending = new WeakMap();
      this.failed = new WeakMap();
      this.cachedBySignature = new Map();
      this.pendingBySignature = new Map();
      this.failedBySignature = new Map();
      return this.generation;
    }
  }

  function createTranslationState() {
    return new TranslationState();
  }

  function isPendingToken(value) {
    return Boolean(value && typeof value === "object" && typeof value.id === "number" && typeof value.signature === "string");
  }

  function getPendingSignature(value) {
    return isPendingToken(value) ? value.signature : value;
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
