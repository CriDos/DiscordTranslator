# Changelog

## 1.0.6 - 2026-05-15

- Expanded the language picker to 249 Google Translate Web languages.
- Added Vietnamese and other newly available Google Translate Web languages.
- Standardized language names to English and sorted them alphabetically.
- Resolved the default reading language from the browser UI locale with English fallback.
- Added locale and alias handling for Google Translate language codes.

## 1.0.5 - 2026-05-14

- Fixed stale rendered-state skips after Discord rerenders or rebuilds same-text inline content.
- Made node-level pending and failed translation state generation-aware after invalidation.
- Prevented failed in-place embed render attempts from keeping stale original snapshots.
- Allowed `package.ps1 -OutputDir` to accept absolute output paths.

## 1.0.4 - 2026-05-14

- Fixed packaged zip paths to use extension-compatible forward-slash entries.
- Removed stale release zip buildup during packaging.
- Hardened incoming embed and inline message rendering against stale Discord rerenders.
- Prevented stale in-flight translation promises from repopulating caches after invalidation.
- Avoided caching partial inline translation payloads after transient inline failures.

## 1.0.3 - 2026-05-14

- Split background translation cache into separate pools for messages, UI labels, and composer text.
- Prevented high-volume message scrolls from evicting rare header, forum, and channel translations.

## 1.0.2 - 2026-05-14

- Added signature-level caching for channel, forum, tooltip, control, and header translations.
- Deduplicated repeated translation requests for identical text while scrolling and rerendering.
- Reduced duplicate Google calls for already-seen titles and labels.

## 1.0.1 - 2026-05-14

- Improved translation handling while scrolling through long chats.
- Reduced waiting time for untranslated messages with better queueing and caching.
- Tightened embed and message translation updates to avoid stale rerenders.
