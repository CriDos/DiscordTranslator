# Discord Translator

Chrome extension for translating Discord Web.

This project is independent and is not affiliated with, endorsed by, or sponsored by Discord Inc.

## Features

- Translates incoming messages.
- Translates text before sending.
- Translates channel and category names.
- Translates forum titles.
- Translates tooltips, headers, and message components.
- Can show the original text together with the translation.
- Supports framed, original, and cool message display styles.
- Supports 249 Google Translate Web languages.
- Lets you choose your reading and writing languages.

## Screenshots

| Menu | Original | Translated |
|---|---|---|
| [<img src="screenshots/menu.png" width="220" alt="Menu">](screenshots/menu.png) | [<img src="screenshots/origin.png" width="220" alt="Original">](screenshots/origin.png) | [<img src="screenshots/translated.png" width="220" alt="Translated">](screenshots/translated.png) |

## Languages

Supports the bundled Google Translate Web language list, synced on 2026-05-15. Language names are shown in English.

## Install

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Click `Load unpacked`.
4. Select this project folder.
5. Refresh Discord if it is already open.

## Use

Open Discord in the browser, click the extension icon, then turn `Enabled` on.

Choose:

- `Read in`: the language you want to read.
- `Send to`: the language you want to write.
- `Show original`: keep the original text visible.
- `Message style`: choose framed, original, or cool rendering.
- `Forum`: translate forum titles.
- `Channels`: translate channel and category names.
- `Components`: translate bot and app buttons and lists.
- `Enabled`: turn the translator on or off.
- `Debug logs`: enable troubleshooting logs.
- `Reset`: restore default settings.

The `T` button near the message box translates your draft before sending.

## Privacy

Original message, draft, channel, category, forum title, and message component text is sent to Google Translate for translation. The extension stores only your settings persistently. See `PRIVACY.md` for details.

## Package

Create a Chrome Web Store zip:

```powershell
.\scripts\package.ps1
```

The zip will be created in `dist/`.

## Русская версия

[README.ru.md](README.ru.md)
