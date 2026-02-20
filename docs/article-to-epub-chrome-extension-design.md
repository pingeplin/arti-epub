# Article to EPUB — Chrome Extension Design Doc

**Status:** Draft  
**Author:** EP  
**Last Updated:** 2026-02-20

---

## 1. Problem Statement

Reading long-form web articles is fragmented across devices. Users want to save articles — with their images — into a portable, offline-friendly format (EPUB) that works with any e-reader. Existing tools either require a server, lose images, or can't handle JS-rendered pages. A Chrome extension solves all three: it runs in-browser, accesses the fully-rendered DOM, and reuses the user's existing session and authentication.

---

## 2. Goals

- Extract the main article body (text + inline images) from any web page
- Bundle everything into a valid `.epub` file and trigger a browser download
- Work entirely client-side — no server, no external API
- Handle the common failure cases gracefully (CORS-blocked images, paginated articles, dynamic content)

---

## 3. Non-Goals (v1)

- Multi-chapter / multi-page book creation (batch multiple URLs)
- Custom EPUB styling themes
- Cloud sync or library management
- Support for paywalled content that requires account login (works only if the user is already logged in)

---

## 4. Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                     Chrome Extension                         │
│                                                             │
│  ┌──────────────┐    message     ┌───────────────────────┐  │
│  │Content Script│ ─────────────► │   Service Worker      │  │
│  │              │                │                       │  │
│  │ Readability.js│               │ • Receives article    │  │
│  │ • Extract     │               │   payload             │  │
│  │   article DOM │               │ • Fetches images      │  │
│  │ • Find images │               │ • Builds EPUB (JSZip) │  │
│  │ • Serialize   │               │ • Triggers download   │  │
│  │   to HTML     │               │                       │  │
│  └──────────────┘                └───────────────────────┘  │
│                                                             │
│  ┌──────────────┐                                           │
│  │  Popup UI    │  (click toolbar icon → triggers pipeline) │
│  └──────────────┘                                           │
└─────────────────────────────────────────────────────────────┘
```

### Component Responsibilities

| Component | Role |
|---|---|
| **Popup UI** | User entry point. Shows title preview, "Download EPUB" button, optional settings |
| **Content Script** | Injected on demand via `chrome.scripting.executeScript()`. Runs Readability.js against the live DOM, collects image URLs, posts result to service worker |
| **Service Worker** | Orchestrates image fetching, constructs EPUB structure using JSZip, triggers `chrome.downloads` |
| **Readability.js** | Mozilla's library (same as Firefox Reader Mode) for main-body extraction |
| **JSZip** | Pure-JS ZIP builder used to assemble the EPUB file format |

---

## 5. Data Flow

```
User clicks toolbar icon
        │
        ▼
Popup opens → user clicks "Convert to EPUB"
        │
        ▼ chrome.scripting.executeScript()
Content Script injected into active tab (Readability.js + content.js)
        │
        ├─ new Readability(document.cloneNode(true)).parse()
        │    → { title, content (HTML string), byline, excerpt }
        │
        ├─ Parse content for <img src="..."> → collect image URLs
        │
        └─ postMessage to Service Worker:
             { title, author, content, imageUrls[] }
                      │
                      ▼
Service Worker receives payload
        │
        ├─ fetch() each image URL → ArrayBuffer
        │    (skip on CORS failure, replace with placeholder)
        │
        ├─ Rewrite <img src> in content HTML → relative paths (e.g. images/img0.jpg)
        │
        ├─ Build EPUB ZIP structure (see Section 6)
        │
        └─ chrome.downloads.download({ url: blobURL, filename: "title.epub" })
```

---

## 6. EPUB Structure

EPUB 3 is a ZIP archive with a specific layout. We construct it manually with JSZip.

```
article.epub (ZIP)
├── mimetype                         ← must be first, uncompressed
├── META-INF/
│   └── container.xml
├── OEBPS/
│   ├── content.opf                  ← manifest + spine + metadata
│   ├── toc.ncx                      ← NCX navigation (EPUB 2 compat)
│   ├── nav.xhtml                    ← EPUB 3 nav
│   ├── chapter.xhtml                ← the article content
│   └── images/
│       ├── img0.jpg
│       └── img1.png
```

### Key Files

**`mimetype`** — plain text, no newline, uncompressed:
```
application/epub+zip
```

**`META-INF/container.xml`**:
```xml
<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
```

**`OEBPS/content.opf`** — lists all assets and defines reading order:
```xml
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>{title}</dc:title>
    <dc:creator>{author}</dc:creator>       <!-- from Readability.js byline -->
    <dc:identifier id="uid">urn:uuid:{uuid}</dc:identifier>
    <dc:language>en</dc:language>
    <dc:source>{originalUrl}</dc:source>    <!-- original article URL -->
    <dc:date>{isoDate}</dc:date>            <!-- conversion date -->
    <meta property="dcterms:modified">{isoTimestamp}</meta> <!-- required by EPUB 3 -->
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="img0" href="images/img0.jpg" media-type="image/jpeg"/>
    <!-- ... -->
  </manifest>
  <spine toc="ncx">
    <itemref idref="chapter"/>
  </spine>
</package>
```

**`OEBPS/nav.xhtml`** — EPUB 3 navigation document (required):
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"
      xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Table of Contents</title></head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>Table of Contents</h1>
      <ol>
        <li><a href="chapter.xhtml">{title}</a></li>
      </ol>
    </nav>
  </body>
</html>
```

**`OEBPS/toc.ncx`** — NCX navigation for EPUB 2 reader backwards compatibility (optional but recommended):
```xml
<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:{uuid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle>
    <text>{title}</text>
  </docTitle>
  <navMap>
    <navPoint id="navpoint-1" playOrder="1">
      <navLabel>
        <text>{title}</text>
      </navLabel>
      <content src="chapter.xhtml"/>
    </navPoint>
  </navMap>
</ncx>
```

> **Note:** The NCX `dtb:uid` value must exactly match the `<dc:identifier>` in `content.opf`. Omit the DOCTYPE declaration — EpubCheck flags external DTD references in EPUB 3 context.

**`OEBPS/chapter.xhtml`** — the article HTML wrapped in valid XHTML:
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>{title}</title></head>
  <body>
    <h1>{title}</h1>
    <!-- Readability.js extracted content goes here -->
    <!-- Images use relative paths: images/img0.jpg -->
  </body>
</html>
```

---

## 7. Key Technical Decisions

### 7.1 Readability.js vs. Custom Selector

Use **Readability.js** as the default. It handles 80-90% of sites well out of the box and requires zero configuration. For sites where it fails, we can add a fallback: let the user manually select a DOM element (future enhancement).

### 7.2 Image Fetching Strategy

Fetch images in the **Service Worker** using `fetch()`. The service worker is not subject to the same CORS restrictions as content scripts for simple GET requests. However, if a server sends `Access-Control-Allow-Origin` headers that still block us, we gracefully skip the image and leave a `[image]` text placeholder in its place. We do **not** want to fail the whole conversion for a single broken image.

### 7.3 JSZip for EPUB Assembly

EPUB = ZIP. JSZip is a pure browser-compatible JS library with no Node.js dependencies. We construct the ZIP manually rather than using an `epub-gen` library, which gives us full control and avoids dependency issues.

### 7.4 `mimetype` File Must Be First and Uncompressed

This is an EPUB spec requirement. JSZip supports `compression: "STORE"` and file ordering — we must handle this explicitly.

```javascript
zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
```

### 7.5 Service Worker Lifetime Management

Chrome MV3 service workers are terminated after **30 seconds of idle time** and have a **5-minute hard cap** per task. For articles with many images, the worker could be killed mid-conversion.

**Mitigation:** The popup keeps a long-lived `chrome.runtime.connect()` port open to the service worker for the duration of the conversion. This resets the 30-second idle timer on every message. The service worker sends progress updates back over this port (which also serves the progress indicator in Phase 3). The port has a 5-minute limit — for extremely large conversions, we reconnect before it expires.

```javascript
// popup.js — keep service worker alive during conversion
const port = chrome.runtime.connect({ name: "epub-conversion" });
port.onMessage.addListener((msg) => {
  if (msg.type === "progress") updateProgressUI(msg);
  if (msg.type === "done") port.disconnect();
});
```

If a conversion exceeds 5 minutes (very unlikely for a single article), we can fall back to `chrome.offscreen` to maintain a keep-alive ping. This is not needed for v1.

### 7.6 HTML to XHTML Sanitization

Readability.js outputs HTML5, but EPUB requires valid XHTML. Before inserting the extracted content into `chapter.xhtml`, we must sanitize:

- Self-close void elements: `<br>` → `<br/>`, `<img ...>` → `<img .../>`
- Remove unsupported elements: `<video>`, `<iframe>`, `<audio>`, `<canvas>`, `<script>`
- Escape or remove invalid XML characters
- Ensure all attribute values are quoted

Use `DOMParser` in the service worker with `"application/xhtml+xml"` to parse and validate, then `XMLSerializer` to re-serialize. Parse errors from `DOMParser` indicate invalid XHTML — fall back to regex-based cleanup if needed.

### 7.7 UUID Generation and Filename Sanitization

**UUID:** Use `crypto.randomUUID()` (available in service workers) to generate the `<dc:identifier>` value. Format as `urn:uuid:{uuid}` per EPUB convention.

**Filename:** The article title is used as the download filename. Sanitize by removing characters invalid in filenames (`/ \ : * ? " < > |`), collapsing whitespace, and truncating to a reasonable length (≤ 200 chars). Fall back to `"article.epub"` if the title is empty or entirely invalid.

```javascript
function sanitizeFilename(title) {
  return title
    .replace(/[/\\:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200) || "article";
}
```

---

## 8. Edge Cases & Mitigations

| Edge Case | Mitigation |
|---|---|
| Image CORS blocked | Skip image, insert `[image unavailable]` placeholder |
| `<img>` with `data:` URI | Include as-is, decode and add to ZIP |
| Lazy-loaded images (`data-src`) | Resolve `data-src` / `data-lazy-src` as fallback |
| Paginated articles | v1: convert current page only. Show warning if pagination detected |
| Very large pages (100+ images) | Process images sequentially, not in parallel; add progress indicator |
| Invalid/relative image URLs | Resolve relative URLs against `window.location.href` in content script before sending |
| Article with no extractable content | Show error in popup: "Could not extract article content from this page" |
| `<video>`, `<iframe>`, `<svg>` in content | Strip `<video>` and `<iframe>` (not supported in EPUB). Inline `<svg>` is allowed in EPUB 3 — keep it |
| HTML5 not valid as XHTML | Sanitize with DOMParser/XMLSerializer before embedding in chapter.xhtml (see Section 7.6) |
| Service worker killed mid-conversion | Keep-alive via `chrome.runtime.connect()` port from popup (see Section 7.5) |

---

## 9. File & Folder Structure

### Source (TypeScript)

```
arti-epub/
├── src/
│   ├── popup/
│   │   ├── popup.html
│   │   └── popup.ts              ← popup entry point
│   ├── content/
│   │   └── content.ts            ← content script entry point (imports Readability)
│   ├── worker/
│   │   └── service-worker.ts     ← epub builder + image fetcher (imports JSZip)
│   └── shared/
│       └── types.ts              ← message types shared across all three contexts
├── dist/                          ← build output (loaded by Chrome)
│   ├── manifest.json
│   ├── popup/
│   │   ├── popup.html
│   │   └── popup.js
│   ├── content/
│   │   └── content.js            ← Readability.js bundled in
│   └── worker/
│       └── service-worker.js     ← JSZip bundled in
├── package.json
├── tsconfig.json
└── build.ts                       ← Bun build script
```

### Shared Types

The `src/shared/types.ts` file defines the message protocol between popup, content script, and service worker. This is one of the main benefits of TypeScript here — the compiler catches mismatched message shapes at build time instead of at runtime.

```typescript
// src/shared/types.ts
export interface ArticlePayload {
  title: string;
  author: string | null;
  content: string;       // HTML string from Readability.js
  imageUrls: string[];
  sourceUrl: string;
}

export interface ProgressMessage {
  type: "progress";
  phase: "extracting" | "fetching-images" | "building-epub";
  current: number;
  total: number;
}

export interface DoneMessage {
  type: "done";
  filename: string;
}

export interface ErrorMessage {
  type: "error";
  message: string;
}

export type WorkerMessage = ProgressMessage | DoneMessage | ErrorMessage;
```

---

## 10. Build Tooling (Bun + TypeScript)

### Why Bun

Bun serves as both the package manager and bundler. It handles TypeScript natively — no separate `tsc` compilation step is needed for bundling. Its role is **build-time only**; the extension runs in the browser.

### Dependencies

```bash
bun init
bun add @anthropic/readability jszip
bun add -d @types/chrome typescript
```

> **Note:** `@anthropic/readability` is a placeholder — use the actual `@pocketknife/readability` or vendored `@pocketnewsroom/readability` or whichever published fork of Mozilla's Readability.js is current. If no published package is suitable, vendor the source directly into `src/content/`.

### Build Script

The extension requires three separate bundles — one per execution context. MV3 service workers do not support dynamic `import()`, so each bundle must be fully self-contained.

```typescript
// build.ts
import { copyFileSync, cpSync } from "fs";

const shared = {
  target: "browser" as const,
  minify: process.env.NODE_ENV === "production",
  sourcemap: process.env.NODE_ENV !== "production" ? ("inline" as const) : ("none" as const),
};

// Content script — Readability.js bundled in
await Bun.build({
  ...shared,
  entrypoints: ["src/content/content.ts"],
  outdir: "dist/content",
});

// Service worker — JSZip bundled in
await Bun.build({
  ...shared,
  entrypoints: ["src/worker/service-worker.ts"],
  outdir: "dist/worker",
});

// Popup
await Bun.build({
  ...shared,
  entrypoints: ["src/popup/popup.ts"],
  outdir: "dist/popup",
});

// Copy static files
copyFileSync("src/popup/popup.html", "dist/popup/popup.html");
copyFileSync("manifest.json", "dist/manifest.json");

console.log("Build complete → dist/");
```

### package.json Scripts

```json
{
  "scripts": {
    "build": "bun run build.ts",
    "build:prod": "NODE_ENV=production bun run build.ts",
    "dev": "bun run --watch build.ts",
    "typecheck": "tsc --noEmit"
  }
}
```

### tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noEmit": true,
    "types": ["chrome"],
    "lib": ["ES2022", "DOM", "DOM.Iterable"]
  },
  "include": ["src/**/*.ts"]
}
```

### Key Build Constraints

| Constraint | Reason |
|---|---|
| Three separate entry points | Popup, content script, and service worker run in isolated contexts — they cannot share a runtime module |
| No code splitting | MV3 service workers cannot use dynamic `import()`. Each bundle must be a single self-contained file |
| `target: "browser"` | Ensures Bun doesn't emit Node.js-specific code (e.g., `require()`, `process`) |
| No remote code | MV3 forbids loading scripts from CDNs at runtime. All libraries must be bundled into the output |

---

## 11. manifest.json

```json
{
  "manifest_version": 3,
  "name": "Article to EPUB",
  "version": "0.1.0",
  "permissions": [
    "activeTab",
    "scripting",
    "downloads"
  ],
  "background": {
    "service_worker": "worker/service-worker.js"
  },
  "action": {
    "default_popup": "popup/popup.html"
  }
}
```

**Why no `content_scripts` or `host_permissions`:**

- Content scripts are injected **on demand** via `chrome.scripting.executeScript()` when the user clicks "Convert to EPUB" in the popup — not on every page load.
- `activeTab` grants temporary host permission to the current tab when the user interacts with the extension (clicking the toolbar icon). No static `host_permissions` needed, which avoids the install-time permission warning and Chrome Web Store review friction.
- JSZip and Readability.js are bundled into their respective output files by Bun — no `importScripts()` or vendored libs needed at runtime.

**Programmatic content script injection** (called from popup.ts):
```typescript
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
await chrome.scripting.executeScript({
  target: { tabId: tab.id },
  files: ["content/content.js"]  // Readability.js is bundled in
});
```

---

## 12. Build Phases

### Phase 1 — PoC (1–2 days)
- Content script extracts article using Readability.js
- Service worker assembles a minimal EPUB (text only, no images)
- File downloads correctly and opens in Calibre / Apple Books

### Phase 2 — Image Support (1–2 days)
- Fetch images in service worker
- Rewrite `src` attributes to relative paths
- Handle CORS failures gracefully

### Phase 3 — Polish (1 day)
- Popup UI with title preview and status
- Progress indicator for image fetching
- Error handling and user-facing messages

### Phase 4 — Edge Cases (ongoing)
- `data-src` lazy image support
- Pagination detection
- Per-site selector overrides

---

## 13. Decisions Log

| Question | Decision |
|---|---|
| User-defined CSS for EPUB styling? | No — keep styling minimal in v1. Ship a single clean embedded stylesheet. |
| i18n support for popup UI? | No — English only for now. |
| Include original URL in EPUB metadata? | Yes — include URL and article author (extracted by Readability.js) in `content.opf` metadata. |
| `srcset` handling? | See Section 14. |
| TypeScript + Bun for build tooling? | Yes — TypeScript catches message-passing bugs at compile time. Bun handles bundling natively with no extra config. See Section 10. |

---

## 14. `srcset` Image Resolution Strategy

Modern sites rarely use a plain `src` alone — they use `srcset` for responsive images:

```html
<img src="photo-400.jpg"
     srcset="photo-400.jpg 400w, photo-800.jpg 800w, photo-1600.jpg 1600w"
     sizes="(max-width: 600px) 400px, 800px">
```

The browser picks the right variant at render time, but we're working with serialized HTML — so we need to pick one ourselves.

### Why Image Size Matters Less Than You'd Think in EPUB

EPUB readers (Kindle, Apple Books, Kobo) always scale images to fit the screen — similar to `max-width: 100%` in CSS. A `1600w` and an `800w` image look identical unless the user zooms in. The extra pixels only bloat the file size.

Most e-ink displays cap around **1072px wide** (Kobo Elipsa, reMarkable), so anything above ~1200px is wasted bytes.

---

### Recommended Strategy: Target ~1200w

Pick the **smallest candidate that is still ≥ 1200px wide**, falling back to the largest available if nothing meets the threshold. This keeps file size reasonable while remaining crisp on all current e-readers.

```javascript
function bestCandidate(candidates) {
  const TARGET = 1200; // px — covers all modern e-ink displays

  const withWidth = candidates
    .filter(([, d]) => d && d.endsWith('w'))
    .map(([url, d]) => ({ url, w: parseFloat(d) }))
    .sort((a, b) => a.w - b.w); // ascending

  if (!withWidth.length) return candidates[candidates.length - 1][0]; // x-descriptor or no descriptor: take last

  // Smallest candidate >= TARGET, or the largest if none qualify
  return (withWidth.find(c => c.w >= TARGET) || withWidth[withWidth.length - 1]).url;
}
```

---

### Alternative Strategy: Pick the Largest

If maximum zoom fidelity is preferred over file size (e.g., for diagram-heavy technical articles), always pick the highest resolution candidate:

```javascript
function resolveImageSrc(img) {
  if (img.srcset) {
    const candidates = img.srcset.split(',')
      .map(s => s.trim().split(/\s+/))
      .filter(([url]) => url);

    const sorted = candidates.sort((a, b) => {
      const parse = d => d ? parseFloat(d) : 0;
      return parse(b[1]) - parse(a[1]); // descending
    });

    if (sorted.length > 0) return new URL(sorted[0][0], window.location.href).href;
  }
  if (img.src) return img.src;
  return img.dataset.src || img.dataset.lazySrc || null;
}
```

This could be exposed as a **user setting** in the popup: "Image quality: Balanced / Maximum."

---

### Resolution Priority Order

```
img.currentSrc  (browser-resolved, handles <picture> automatically)
    → srcset parsed with bestCandidate() [recommended] or largest [alternative]
        → src
            → data-src / data-lazy-src
                → skip (log warning)
```

### Edge Cases

| Scenario | Handling |
|---|---|
| `srcset` with only `x` descriptors (e.g. `2x`) | Sort numerically descending, take first |
| `srcset` with mixed `w` and `x` | Treat all as numeric, sort descending — good enough for v1 |
| Relative URLs in `srcset` | Resolve against `window.location.href` using `new URL(candidate, base)` |
| `<picture>` element with `<source srcset>` | Query `img.currentSrc` — the browser has already resolved the best match |

### `<picture>` Element — The Easiest Case

For `<picture>`, the browser has already done the work:

```javascript
// img.currentSrc is the URL the browser actually loaded
// This is always the right answer — use it directly
if (img.currentSrc) return img.currentSrc;
```

`currentSrc` is available on any `<img>` that has loaded, including those inside `<picture>`. So in practice, **check `currentSrc` first** before parsing `srcset` manually — it handles both cases cleanly.
