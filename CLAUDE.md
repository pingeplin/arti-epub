# arti-epub

Chrome MV3 extension that converts web articles to EPUB files using Mozilla's Readability.js and JSZip.

## Build & Run

```bash
bun install                # Install dependencies
bun run build              # Dev build (inline sourcemaps)
bun run build:prod         # Production (minified, no sourcemaps)
bun run dev                # Watch mode
bun run typecheck          # Type checking only
```

Load `dist/` as an unpacked extension in `chrome://extensions` (developer mode).

## Architecture

Three separate execution contexts, each bundled independently by Bun:

- **Content script** (`src/content/`) — Injected on-demand via `chrome.scripting.executeScript`. Extracts article with Readability.js, resolves image URLs (srcset/currentSrc/data-src), sends `ArticlePayload` to service worker.
- **Service worker** (`src/worker/`) — Fetches images, sanitizes HTML→XHTML via regex (no DOM available), builds EPUB with JSZip, triggers download via base64 data URL.
- **Popup** (`src/popup/`) — UI for triggering conversion. Opens a keep-alive port to prevent service worker idle timeout (30s). Displays progress updates.

Message types are defined in `src/shared/types.ts`. Port connections are keyed by `tabId` — the popup sends `{tabId}` over the port so the service worker can route responses back.

## Key Constraints

- **No DOM in service workers**: `URL.createObjectURL`, `document`, `DOMParser` are unavailable. Use base64 data URLs for downloads and regex-based HTML→XHTML conversion.
- **Service worker lifetime**: 30s idle timeout, 5min hard limit. The popup's keep-alive port and progress messages prevent premature termination.
- **EPUB XHTML compliance**: Void elements must self-close, named entities must be numeric references, bare `&` must be escaped, invalid XML chars stripped.
- **No code splitting**: MV3 requires self-contained bundles per entry point.

## Code Style

- TypeScript strict mode, ES2022 target
- No test framework configured yet
- Graceful degradation over hard failures (e.g., CORS-blocked images are skipped)
- Shared types prevent message protocol mismatches between contexts
