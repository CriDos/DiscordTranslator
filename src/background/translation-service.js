(function initTranslationService(global) {
  const {
    Logger,
    getSupportedLanguageValue,
    isSameLanguage,
    normalizeLang,
    normalizeText,
    TranslationTextUtils
  } = global.DiscordTranslator;
  const logger = Logger.createLogger("translation");
  const {
    canSkip,
    decodeHtmlEntity: decodeHtmlEntityShared,
    protectText,
    sameMeaning
  } = TranslationTextUtils;

  // Google Translate endpoint.
  const GOOGLE_TRANSLATE_URL = "https://translate-pa.googleapis.com/v1/translateHtml";
  const GOOGLE_TRANSLATE_API_KEY = "AIzaSyATBXajvzQLTDHEQbcpq0Ihe0vWDHmO520";

  // Request sizing and cache.
  const CACHE_SCOPE_LIMITS = Object.freeze({
    messages: 1000,
    ui: 1000,
    composer: 250
  });
  const DEFAULT_CACHE_SCOPE = "messages";
  const MAX_TEXT_LENGTH = 8000;

  // Request timing and retries.
  const REQUEST_TIMEOUT_MS = 10000;
  const QUEUE_TIMEOUT_MS = 45000;
  const RETRY_DELAYS_MS = [350, 900];
  const RATE_LIMIT_RETRY_DELAY_MS = 12000;
  const MIN_RATE_LIMIT_RETRY_DELAY_MS = 10000;
  const MAX_RATE_LIMIT_RETRY_DELAY_MS = 15000;

  // Queue and failure protection.
  const MAX_CONCURRENT_GOOGLE_REQUESTS = 3;
  const MAX_QUEUED_GOOGLE_REQUESTS = 30;
  const MAX_RECENT_GOOGLE_FAILURES = 4;
  const CIRCUIT_BREAKER_MS = 15000;

  // Language detection.
  const CONFIDENT_LANGUAGE_PERCENTAGE = 70;

  class LruCache {
    constructor(limit) {
      this.limit = limit;
      this.values = new Map();
    }

    get(key) {
      if (!this.values.has(key)) {
        return null;
      }

      const value = this.values.get(key);
      this.values.delete(key);
      this.values.set(key, value);
      return value;
    }

    set(key, value) {
      this.values.set(key, value);

      while (this.values.size > this.limit) {
        this.values.delete(this.values.keys().next().value);
      }
    }
  }

  function createScopedCaches(legacyCache = null) {
    return {
      messages: legacyCache || new LruCache(CACHE_SCOPE_LIMITS.messages),
      ui: new LruCache(CACHE_SCOPE_LIMITS.ui),
      composer: new LruCache(CACHE_SCOPE_LIMITS.composer)
    };
  }

  function sanitizeCacheScope(value) {
    const scope = String(value || DEFAULT_CACHE_SCOPE).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(CACHE_SCOPE_LIMITS, scope) ? scope : DEFAULT_CACHE_SCOPE;
  }

  class TranslationService {
    constructor({ fetchImpl = null, cache = null, caches = null } = {}) {
      this.fetch = fetchImpl || global.fetch.bind(global);
      this.fetchMode = fetchImpl ? "custom" : "bound-global";
      this.caches = caches || createScopedCaches(cache);
      this.cache = this.caches.messages;
      this.pending = new Map();
      this.activeGoogleRequests = 0;
      this.googleQueue = [];
      this.recentGoogleFailures = [];
      this.pauseGoogleUntil = 0;
      logger.info("translation service initialized", { fetchMode: this.fetchMode });
    }

    async translate(message) {
      const text = normalizeText(message.text || "");
      const requestedTo = message.to || message.targetLang || "en";
      const requestedFrom = message.from || message.sourceLang || "auto";
      const normalizedTo = normalizeLang(requestedTo);
      const to = getSupportedLanguageValue(requestedTo, false);
      const from = getSupportedLanguageValue(requestedFrom, true);
      const cacheScope = sanitizeCacheScope(message.cacheScope);
      const cache = this.getCache(cacheScope);

      if (!text) {
        logger.debug("empty text skipped");
        return { ok: true, text: "", lang: "auto", skipped: true };
      }

      if (normalizedTo === "auto") {
        throw new Error("Target language cannot be auto");
      }

      if (!to) {
        throw new Error("Unsupported target language");
      }

      if (!from) {
        throw new Error("Unsupported source language");
      }

      if (text.length > MAX_TEXT_LENGTH) {
        throw new Error(`Text is too long to translate (${text.length}/${MAX_TEXT_LENGTH} characters)`);
      }

      const cacheKey = JSON.stringify({
        from,
        to,
        text
      });
      const cached = cache.get(cacheKey);
      if (cached) {
        logger.info("cache hit", { to, cacheScope, length: text.length });
        return { ok: true, ...cached, cached: true };
      }

      const pending = this.pending.get(cacheKey);
      if (pending) {
        logger.info("pending request joined", { to, cacheScope, length: text.length });
        return pending.then((response) => this.cacheJoinedResult(cache, cacheKey, response));
      }

      logger.info("translation started", {
        from,
        to,
        cacheScope,
        length: text.length
      });
      const request = this.translateUncached({ text, from, to, cache, cacheKey })
        .finally(() => {
          this.pending.delete(cacheKey);
        });
      this.pending.set(cacheKey, request);
      return request;
    }

    async translateUncached({ text, from, to, cache, cacheKey }) {
      const detected = await this.detectLanguage(text);
      if (canSkip(text, to, detected)) {
        const detectedTarget = isSameLanguage(detected.language, to);
        logger.info("same language skipped", {
          detected: detected.language,
          percentage: detected.percentage,
          reason: detectedTarget ? "same-language" : "already-target",
          to
        });
        const result = {
          text,
          lang: detectedTarget ? detected.language : to,
          skipped: true,
          reason: detectedTarget ? "same-language" : "already-target"
        };
        return this.cacheResult(cache, cacheKey, result);
      }

      if (from !== "auto" && detected.confident && !isSameLanguage(detected.language, from)) {
        logger.info("unexpected source language skipped", {
          detected: detected.language,
          expected: from,
          percentage: detected.percentage,
          to
        });
        const result = {
          text,
          lang: detected.language,
          skipped: true,
          reason: "unexpected-source-language"
        };
        return this.cacheResult(cache, cacheKey, result);
      }

      const sourceLang = from === "auto" || !detected.confident ? "auto" : from;
      if (sourceLang !== from) {
        logger.info("google source language adjusted", {
          detected: detected.language,
          expected: from,
          sourceLang,
          confident: detected.confident,
          percentage: detected.percentage
        });
      }
      const protectedText = protectText(text);
      const result = await this.googleTranslate(protectedText.text, to, sourceLang);
      result.text = protectedText.restore(result.text);

      if (sameMeaning(text, result.text)) {
        logger.info("unchanged translation skipped", {
          detected: result.lang,
          to
        });
        const skipped = {
          text,
          lang: result.lang,
          skipped: true,
          reason: "unchanged"
        };
        return this.cacheResult(cache, cacheKey, skipped);
      }

      cache.set(cacheKey, result);
      logger.info("translation finished", {
        detected: result.lang,
        to,
        sourceLength: text.length,
        translatedLength: String(result.text || "").length
      });
      return { ok: true, ...result };
    }

    cacheResult(cache, cacheKey, result) {
      cache.set(cacheKey, result);
      return { ok: true, ...result };
    }

    cacheJoinedResult(cache, cacheKey, response) {
      if (!response?.ok) {
        return response;
      }

      const { ok, cached, ...result } = response;
      cache.set(cacheKey, result);
      return response;
    }

    getCache(cacheScope) {
      if (!this.caches[cacheScope]) {
        this.caches[cacheScope] = new LruCache(CACHE_SCOPE_LIMITS[cacheScope] || CACHE_SCOPE_LIMITS.messages);
      }

      return this.caches[cacheScope];
    }

    detectLanguage(text) {
      return new Promise((resolve) => {
        chrome.i18n.detectLanguage(text, (result) => {
          const best = result?.languages?.[0];
          const language = normalizeLang(best?.language || "und");
          const percentage = Number(best?.percentage || 0);
          logger.debug("language detected", {
            language,
            percentage,
            reliable: Boolean(result?.isReliable)
          });

          resolve({
            language,
            percentage,
            confident: Boolean(result?.isReliable) || percentage >= CONFIDENT_LANGUAGE_PERCENTAGE
          });
        });
      });
    }

    async googleTranslate(text, to, from = "auto") {
      return this.enqueueGoogleRequest(() => this.googleTranslateWithRetry(text, to, from));
    }

    async enqueueGoogleRequest(task) {
      if (Date.now() < this.pauseGoogleUntil) {
        throw new Error("Translation service is cooling down after repeated failures");
      }

      if (this.activeGoogleRequests >= MAX_CONCURRENT_GOOGLE_REQUESTS) {
        if (this.googleQueue.length >= MAX_QUEUED_GOOGLE_REQUESTS) {
          throw new Error("Translation queue is full");
        }

        let releaseWaiter = null;
        try {
          await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              this.googleQueue = this.googleQueue.filter((waiter) => waiter !== resolve);
              reject(new Error("Translation queue timed out"));
            }, QUEUE_TIMEOUT_MS);
            releaseWaiter = () => clearTimeout(timeout);
            this.googleQueue.push(resolve);
          });
        } finally {
          releaseWaiter?.();
        }
      }

      if (Date.now() < this.pauseGoogleUntil) {
        this.wakeNextGoogleRequest();
        throw new Error("Translation service is cooling down after repeated failures");
      }

      this.activeGoogleRequests += 1;
      try {
        return await task();
      } finally {
        this.activeGoogleRequests -= 1;
        this.wakeNextGoogleRequest();
      }
    }

    wakeNextGoogleRequest() {
      const next = this.googleQueue.shift();
      if (next) {
        next();
      }
    }

    async googleTranslateWithRetry(text, to, from = "auto") {
      let lastError = null;

      for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
        try {
          logger.info("google request attempt", { from, to, length: text.length, attempt: attempt + 1 });
          const result = await this.fetchGoogleTranslate(text, to, from);
          this.recentGoogleFailures = [];
          return result;
        } catch (error) {
          lastError = error;
          if (!isRetryableError(error) || attempt === RETRY_DELAYS_MS.length) {
            break;
          }
          const retryDelayMs = getRetryDelayMs(error, attempt);
          if (isRateLimitError(error)) {
            this.openRateLimitCooldown(error, retryDelayMs, "google rate limit cooldown scheduled", "delayMs");
          }
          logger.warn("google request retry scheduled", {
            attempt: attempt + 1,
            delayMs: retryDelayMs,
            error
          });
          await delay(retryDelayMs);
        }
      }

      logger.error("google request failed", { to, length: text.length, error: lastError });
      this.noteGoogleFailure(lastError);
      throw lastError;
    }

    async fetchGoogleTranslate(text, to, from = "auto") {
      const result = await this.fetchGoogleTranslateHtml(text, to, from);
      return {
        text: decodeHtmlEntity(result.text),
        lang: result.lang
      };
    }

    async fetchGoogleTranslateHtml(text, to, from = "auto") {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      try {
        const response = await this.fetch(GOOGLE_TRANSLATE_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json+protobuf",
            "x-goog-api-key": GOOGLE_TRANSLATE_API_KEY
          },
          body: JSON.stringify([[text, from, to], "te_lib"]),
          signal: controller.signal
        });

        if (!response.ok) {
          const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("Retry-After"));
          logger.warn("google http error", { status: response.status, retryAfterMs, to });
          throw createHttpError(response.status, retryAfterMs);
        }

        const payload = await response.json();
        if (!Array.isArray(payload) || typeof payload?.[0]?.[0] !== "string") {
          logger.error("google response shape invalid", { to });
          throw createResponseShapeError();
        }

        const translatedText = String(payload?.[0]?.[0] || "");
        const detectedLang = String(payload?.[1]?.[0] || "auto");

        return {
          text: translatedText,
          lang: detectedLang
        };
      } catch (error) {
        if (error?.name === "AbortError") {
          const timeoutError = new Error("Google Translate request timed out");
          timeoutError.name = "AbortError";
          throw timeoutError;
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }

    noteGoogleFailure(error) {
      if (!isRetryableError(error)) {
        return;
      }

      if (isRateLimitError(error)) {
        this.openRateLimitCooldown(error, getRateLimitDelayMs(error), "google rate limit cooldown opened", "pauseMs");
        return;
      }

      const now = Date.now();
      this.recentGoogleFailures = this.recentGoogleFailures
        .filter((time) => now - time < CIRCUIT_BREAKER_MS)
        .concat(now);

      if (this.recentGoogleFailures.length >= MAX_RECENT_GOOGLE_FAILURES) {
        this.pauseGoogleUntil = now + CIRCUIT_BREAKER_MS;
        this.recentGoogleFailures = [];
        logger.warn("google circuit breaker opened", { pauseMs: CIRCUIT_BREAKER_MS });
      }
    }

    openRateLimitCooldown(error, delayMs, message, delayKey) {
      this.pauseGoogleUntil = Math.max(this.pauseGoogleUntil, Date.now() + delayMs);
      logger.warn(message, {
        [delayKey]: delayMs,
        retryAfterMs: error.retryAfterMs || 0
      });
    }
  }

  function createResponseShapeError() {
    const error = new Error("Unexpected Google Translate response");
    error.name = "GoogleResponseShapeError";
    return error;
  }

  function createHttpError(status, retryAfterMs = 0) {
    const error = new Error(`Google Translate returned HTTP ${status}`);
    error.status = status;
    if (status === 429) {
      error.retryAfterMs = retryAfterMs;
    }
    return error;
  }

  function isRateLimitError(error) {
    return error?.status === 429;
  }

  function isRetryableError(error) {
    if (error?.name === "AbortError") {
      return true;
    }

    if (typeof error?.status === "number") {
      return error.status === 408 || error.status === 429 || error.status >= 500;
    }

    return error?.name === "TypeError";
  }

  function getRetryDelayMs(error, attempt) {
    if (isRateLimitError(error)) {
      return getRateLimitDelayMs(error);
    }

    return RETRY_DELAYS_MS[attempt];
  }

  function getRateLimitDelayMs(error) {
    return clampRateLimitDelayMs(error?.retryAfterMs);
  }

  function clampRateLimitDelayMs(value) {
    if (!Number.isFinite(value) || value <= 0) {
      return RATE_LIMIT_RETRY_DELAY_MS;
    }

    return Math.min(
      MAX_RATE_LIMIT_RETRY_DELAY_MS,
      Math.max(MIN_RATE_LIMIT_RETRY_DELAY_MS, value)
    );
  }

  function parseRetryAfterMs(value) {
    const retryAfter = String(value || "").trim();
    if (!retryAfter) {
      return 0;
    }

    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      return seconds * 1000;
    }

    const date = Date.parse(retryAfter);
    return Number.isFinite(date) ? date - Date.now() : 0;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function decodeHtmlEntity(value) {
    if (typeof decodeHtmlEntityShared === "function") {
      return decodeHtmlEntityShared(value);
    }

    const textarea = global.document?.createElement?.("textarea");
    if (textarea) {
      textarea.innerHTML = value;
      return textarea.value;
    }

    return String(value || "");
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    TranslationService
  };
})(globalThis);
