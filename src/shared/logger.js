(function initLogger(global) {
  // Keys whose values must never be written to logs.
  const SENSITIVE_DETAIL_KEYS = /authorization|body|content|cookie|password|payload|prompt|secret|text|token/i;

  class Logger {
    constructor(source) {
      this.source = source;
    }

    debug(message, details = {}) {
      return writeIfEnabled("debug", this.source, message, details);
    }

    info(message, details = {}) {
      return writeIfEnabled("info", this.source, message, details);
    }

    warn(message, details = {}) {
      return write("warn", this.source, message, details);
    }

    error(message, details = {}) {
      return write("error", this.source, message, details);
    }
  }

  function createLogger(source) {
    return new Logger(source);
  }

  const state = {
    debugEnabled: false
  };

  function configure(options = {}) {
    state.debugEnabled = Boolean(options.debugEnabled);
  }

  function writeIfEnabled(level, source, message, details) {
    return state.debugEnabled ? write(level, source, message, details) : Promise.resolve(null);
  }

  function write(level, source, message, details) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      time: new Date().toISOString(),
      level,
      source,
      message,
      version: getAppVersion(),
      details: sanitizeDetails(details)
    };

    if (isContextInvalidatedError(entry.details?.error)) {
      return Promise.resolve(entry);
    }

    writeConsole(entry);
    return Promise.resolve(entry);
  }

  function sanitizeDetails(details) {
    if (!details || typeof details !== "object") {
      return {};
    }

    try {
      const json = JSON.stringify(details, (key, value) => {
        if (key && SENSITIVE_DETAIL_KEYS.test(key)) {
          return "[Redacted]";
        }
        if (value instanceof Error) {
          return {
            name: value.name,
            message: value.message
          };
        }
        if (typeof value === "string") {
          return value.length > 220 ? `${value.slice(0, 220)}...` : value;
        }
        if (typeof Node !== "undefined" && value instanceof Node) {
          return `[Node ${value.nodeName}]`;
        }
        if (typeof value === "function") {
          return "[Function]";
        }
        return value;
      });
      return JSON.parse(json || "{}");
    } catch (error) {
      return { serializationError: error instanceof Error ? error.message : String(error) };
    }
  }

  function writeConsole(entry) {
    const method = entry.level === "error" ? "error" :
      entry.level === "warn" ? "warn" :
        entry.level === "debug" ? "debug" : "info";
    console[method](formatConsoleEntry(entry));
  }

  function formatConsoleEntry(entry) {
    const detail = summarizeDetails(entry.details);
    const suffix = detail ? ` | ${detail}` : "";
    return `[Discord Translator ${entry.version}][${entry.source}][${entry.level}] ${entry.message}${suffix}`;
  }

  function summarizeDetails(details) {
    if (!details || typeof details !== "object") {
      return "";
    }

    const parts = [];
    for (const [key, value] of Object.entries(details)) {
      if (value === undefined || value === null || value === "") {
        continue;
      }

      if (key === "error" && typeof value === "object") {
        parts.push(`error=${value.message || value.name || "unknown"}`);
        continue;
      }

      if (typeof value === "object") {
        continue;
      }

      parts.push(`${key}=${String(value)}`);
    }

    return parts.slice(0, 6).join(", ");
  }

  function getAppVersion() {
    try {
      return global.chrome?.runtime?.getManifest?.().version || "dev";
    } catch {
      return "dev";
    }
  }

  function formatError(error) {
    if (error && typeof error === "object" && "message" in error) {
      return String(error.message);
    }
    return error instanceof Error ? error.message : String(error);
  }

  function isContextInvalidatedError(error) {
    return /Extension context invalidated|message channel closed|receiving end does not exist|Could not establish connection/i.test(formatError(error));
  }

  global.DiscordTranslator = {
    ...(global.DiscordTranslator || {}),
    Logger: {
      configure,
      createLogger
    }
  };
})(globalThis);
