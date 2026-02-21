# arti-epub

Convert web articles to EPUB e-books, right from your browser.

A Chrome extension that extracts article content using Mozilla's Readability.js, fetches embedded images, and bundles everything into a valid EPUB 3 file — entirely client-side, no server required.

<!-- TODO: Add screenshot/GIF of the extension in action -->

## Features

- **Article extraction** — Uses the same engine as Firefox Reader Mode to isolate content from boilerplate
- **Image preservation** — Intelligently resolves responsive `srcset` attributes, targeting ~1200px for e-reader optimal display
- **Metadata editing** — Edit title, author, and source URL before generating the EPUB
- **Progress tracking** — Real-time progress bar across extraction, image fetching, and EPUB building phases
- **Graceful degradation** — CORS-blocked images are skipped rather than failing the conversion
- **Works with authenticated content** — Runs in the context of your logged-in browser session

## Installation

### From source

Requires [Bun](https://bun.sh/).

```bash
git clone https://github.com/your-username/arti-epub.git
cd arti-epub
bun install
bun run build
```

Then load the extension in Chrome:

1. Navigate to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select the `dist/` directory

## Usage

1. Navigate to any article you want to save
2. Click the arti-epub toolbar icon
3. Review or edit the title, author, and source URL
4. Click **Convert** — the EPUB downloads automatically

## Development

```bash
bun run build        # Dev build (inline sourcemaps)
bun run build:prod   # Production build (minified, no sourcemaps)
bun run dev          # Watch mode (auto-rebuild on changes)
bun run typecheck    # TypeScript strict mode check
```

## Architecture

Three isolated execution contexts, each bundled independently:

```
┌─────────┐   click    ┌──────────────────┐  executeScript  ┌────────────────┐
│  Popup  │ ─────────► │  Service Worker  │ ──────────────► │ Content Script │
│  (UI)   │ ◄───────── │  (EPUB builder)  │ ◄────────────── │ (extraction)   │
└─────────┘  progress   └──────────────────┘   ArticlePayload └────────────────┘
  keep-alive port              │
                               ▼
                        chrome.downloads
                         (base64 data URL)
```

- **Content script** (`src/content/`) — Injected on-demand into the active tab. Extracts the article with Readability.js, resolves image URLs from srcset/currentSrc/data-src, and sends the payload to the service worker.
- **Service worker** (`src/worker/`) — Fetches images, sanitizes HTML→XHTML via regex (no DOM available in MV3 service workers), assembles the EPUB with JSZip, and triggers the download.
- **Popup** (`src/popup/`) — Toolbar UI for triggering conversion and displaying progress. Maintains a keep-alive port connection to prevent the service worker's 30-second idle timeout.

### Project structure

```
src/
├── content/
│   └── content.ts          # Article extraction & image URL resolution
├── worker/
│   └── service-worker.ts   # Image fetching, XHTML sanitization, EPUB assembly
├── shared/
│   └── types.ts            # Typed message protocol shared across contexts
└── popup/
    ├── popup.html          # Extension popup UI
    └── popup.ts            # User interaction & progress display
```

### MV3 constraints

| Constraint | Impact |
|---|---|
| No DOM in service workers | `DOMParser`, `URL.createObjectURL`, `document` unavailable — regex-based XHTML conversion, base64 data URLs for downloads |
| 30s idle / 5min hard timeout | Keep-alive port + progress messages prevent premature termination |
| No dynamic imports | Each context requires a fully self-contained bundle |
| `activeTab` permission model | Content script injected on-demand — no broad host permissions required |

## Built with

- [Readability.js](https://github.com/mozilla/readability) — Article extraction (Mozilla)
- [JSZip](https://stuk.github.io/jszip/) — EPUB/ZIP assembly
- [Bun](https://bun.sh/) — Bundler and package manager
- [TypeScript](https://www.typescriptlang.org/) — Strict mode, ES2022 target

## Permissions

| Permission | Purpose |
|---|---|
| `activeTab` | Temporary access to the current tab when you click the extension icon |
| `scripting` | Inject the content script to extract the article |
| `downloads` | Trigger the EPUB file download |

## Known limitations

- Single-page articles only — no pagination or "next page" support
- Images behind strict CORS policies are skipped
- Chrome only (Manifest V3) — not tested on other Chromium browsers or Firefox

## License

[MIT](LICENSE)
