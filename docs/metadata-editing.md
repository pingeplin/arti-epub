# Feature: Pre-download Metadata Editing

**Status:** Implemented
**Author:** EP
**Date:** 2026-02-21
**Last Updated:** 2026-02-21

---

## 1. Problem Statement

The extension previously had a single "Convert to EPUB" button that immediately extracted the article and built the EPUB using whatever title, author, and URL the page provided. Web pages frequently have noisy titles (e.g., including the site name), missing author fields, or URLs cluttered with tracking parameters. Users need to review and correct these metadata fields before the EPUB is generated, since editing EPUB metadata after the fact requires separate tools.

---

## 2. Goals

- Let users review and edit title, author, and source URL before EPUB generation
- Pre-fill the form with the best available defaults (tab title, page URL)
- Keep the single-click conversion path fast — editing is optional, not mandatory

## 3. Non-Goals

- Editing article body content or selecting which images to include
- Persisting metadata edits across sessions or pages
- Adding metadata fields beyond title, author, and source URL (e.g., language, publisher)

---

## 4. Design

### 4.1 User-facing flow

The popup always shows an editable form when opened:

1. User clicks the extension icon — popup opens with a form pre-filled with the tab title, empty author, and tab URL
2. User optionally edits fields, then clicks "Download EPUB"
3. Progress bar shows extraction → image fetching → EPUB building
4. Download completes, form re-appears for another conversion

For restricted pages (`chrome://`, `about:`, etc.), the form is hidden and an error message is shown instead.

### 4.2 Message flow

The metadata editing inserts a round-trip between extraction and EPUB building via the existing port connection:

```
User clicks "Download EPUB"
  → Popup injects content.js, opens keep-alive port
  → Content script extracts article, sends payload to worker
  → Worker stores payload in pendingPayloads map, sends metadata-preview to popup
  → Popup auto-confirms with current form values via metadata-confirmed
  → Worker merges confirmed metadata into stored payload, builds EPUB
  → Worker sends progress/done/error to popup via port
```

The popup auto-confirms immediately on receiving `metadata-preview` — the user edits the form *before* clicking "Download EPUB", not after extraction. This keeps the UX snappy while still allowing the worker to gate EPUB building on explicit confirmation.

### 4.3 Error path

```
Content script → sends "convert-to-epub-error" to worker (unchanged)
Worker → forwards error to popup via port (existing behavior)
Popup → shows error, re-enables "Download EPUB" button
```

The worker does not send `metadata-preview` if the content script reports an error. The existing error handler covers this path without changes.

### 4.4 Cleanup

The `pendingPayloads` map entry is deleted:
- On `metadata-confirmed` (normal path — entry consumed)
- On port disconnect (user closes popup without confirming)

This prevents memory leaks in the service worker.

---

## 5. Message Types

Two new message types were added to `src/shared/types.ts`:

```
MetadataPreviewMessage  (worker → popup via port)
  { type: "metadata-preview", title: string, author: string, sourceUrl: string }

MetadataConfirmedMessage  (popup → worker via port)
  { type: "metadata-confirmed", title: string, author: string, sourceUrl: string }
```

A `PopupMessage` union formalizes all popup→worker port messages:

```
PopupMessage = { tabId: number } | MetadataConfirmedMessage
```

`MetadataPreviewMessage` was added to the existing `WorkerMessage` union.

---

## 6. Alternatives Considered

### A. Two-step UI (extract first, then show form)

The initial implementation showed the form only after extraction completed, replacing the convert button with a metadata form. This was functional but felt slow — users had to click "Convert", wait for extraction, then edit fields and click again.

**Rejected because:** Extra click and wait time for every conversion, even when no edits are needed.

### B. Popup-only metadata (no worker round-trip)

The popup could read `tab.title` and `tab.url`, let the user edit, then pass metadata overrides alongside the content script injection — skipping the metadata-preview/confirmed exchange entirely.

**Rejected because:** This would require changing the content script → worker message protocol to include metadata overrides, or adding a new popup → worker message. The round-trip approach reuses the existing port and keeps metadata merging in a single place (the worker).

### C. Inline editing after download

Let users convert immediately, then edit EPUB metadata in a post-processing step within the extension.

**Rejected because:** Requires re-zipping the EPUB after editing, significantly more complex, and poor UX (users expect the downloaded file to be final).

---

## 7. Files Modified

| File | Change |
|---|---|
| `src/shared/types.ts` | Added `MetadataPreviewMessage`, `MetadataConfirmedMessage`, `PopupMessage` types; updated `WorkerMessage` union |
| `src/worker/service-worker.ts` | Added `pendingPayloads` map; `convert-to-epub` handler stores payload and sends preview instead of building immediately; port listener handles `metadata-confirmed`; disconnect cleanup |
| `src/popup/popup.html` | Replaced title preview + convert button with always-visible metadata form (title, author, source URL inputs + "Download EPUB" button) |
| `src/popup/popup.ts` | Pre-fills form on open; "Download EPUB" triggers extraction; auto-confirms on `metadata-preview`; error/done states restore form |

---

## 8. Verification

- [x] `bun run build` — no build errors
- [x] `bun run typecheck` — no type errors
- [ ] Form appears with pre-filled title and source URL on popup open
- [ ] Edited title appears in downloaded EPUB metadata and content
- [ ] Page with no author: field is empty but editable
- [ ] Close popup mid-conversion, reopen and convert — works cleanly
- [ ] Restricted page (`chrome://extensions`) shows error, not the form
