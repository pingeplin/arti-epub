import { Readability } from "@mozilla/readability";
import type { ArticlePayload } from "../shared/types";

/**
 * Srcset candidate after parsing.
 */
interface SrcsetCandidate {
  url: string;
  width: number | null; // w descriptor value
  density: number | null; // x descriptor value
}

const TARGET_WIDTH = 1200;

/**
 * Parse an HTML srcset attribute into an array of candidates.
 */
function parseSrcset(srcset: string): SrcsetCandidate[] {
  const candidates: SrcsetCandidate[] = [];
  // srcset entries are comma-separated; each entry is "url descriptor?"
  const entries = srcset.split(",").map((s) => s.trim()).filter(Boolean);

  for (const entry of entries) {
    const parts = entry.split(/\s+/);
    if (parts.length === 0) continue;

    const url = parts[0];
    let width: number | null = null;
    let density: number | null = null;

    if (parts.length >= 2) {
      const descriptor = parts[1];
      if (descriptor.endsWith("w")) {
        width = parseFloat(descriptor);
      } else if (descriptor.endsWith("x")) {
        density = parseFloat(descriptor);
      }
    }

    if (url) {
      candidates.push({ url, width, density });
    }
  }

  return candidates;
}

/**
 * Pick the best candidate from a parsed srcset.
 *
 * For `w` descriptors: smallest candidate >= 1200px wide, or the largest if
 * none meet the threshold.
 *
 * For `x` descriptors: sort descending by density, take first (highest DPR).
 *
 * If mixed `w` and `x`, treat all numeric values as a single sort descending
 * and take first.
 */
function bestCandidate(candidates: SrcsetCandidate[]): string | null {
  if (candidates.length === 0) return null;

  const hasWidth = candidates.some((c) => c.width !== null);
  const hasDensity = candidates.some((c) => c.density !== null);

  if (hasWidth && !hasDensity) {
    // Pure w descriptors
    const sorted = [...candidates]
      .filter((c) => c.width !== null)
      .sort((a, b) => a.width! - b.width!);

    // Smallest candidate >= TARGET_WIDTH
    const qualifying = sorted.find((c) => c.width! >= TARGET_WIDTH);
    if (qualifying) return qualifying.url;

    // Otherwise the largest available
    return sorted[sorted.length - 1]?.url ?? null;
  }

  if (hasDensity && !hasWidth) {
    // Pure x descriptors - sort descending, take first (highest resolution)
    const sorted = [...candidates]
      .filter((c) => c.density !== null)
      .sort((a, b) => b.density! - a.density!);
    return sorted[0]?.url ?? null;
  }

  // Mixed or unknown - extract numeric value (w or x), sort descending, take first
  const withValue = candidates
    .map((c) => ({
      url: c.url,
      value: c.width ?? c.density ?? 0,
    }))
    .sort((a, b) => b.value - a.value);

  return withValue[0]?.url ?? null;
}

/**
 * Resolve a possibly relative URL against the page's base URL.
 */
function resolveUrl(raw: string): string {
  try {
    return new URL(raw, window.location.href).href;
  } catch {
    return raw;
  }
}

/**
 * Determine the best image URL for a given <img> element following the
 * resolution priority chain:
 *
 *   currentSrc -> srcset (bestCandidate ~1200w) -> src -> data-src / data-lazy-src -> skip
 */
function resolveImageUrl(img: HTMLImageElement): string | null {
  // 1. currentSrc (browser-resolved; handles <picture> automatically)
  if (img.currentSrc) {
    return resolveUrl(img.currentSrc);
  }

  // 2. srcset parsed with bestCandidate targeting ~1200w
  const srcset = img.getAttribute("srcset");
  if (srcset) {
    const candidates = parseSrcset(srcset);
    const best = bestCandidate(candidates);
    if (best) return resolveUrl(best);
  }

  // 3. src attribute
  const src = img.getAttribute("src");
  if (src && !isPlaceholder(src)) {
    return resolveUrl(src);
  }

  // 4. Lazy-loaded data attributes
  const dataSrc = img.getAttribute("data-src");
  if (dataSrc) return resolveUrl(dataSrc);

  const dataLazySrc = img.getAttribute("data-lazy-src");
  if (dataLazySrc) return resolveUrl(dataLazySrc);

  // 5. Skip
  return null;
}

/**
 * Heuristic to detect placeholder/empty src values (tiny inline images,
 * blank GIFs, etc.) that should not be treated as real sources.
 */
function isPlaceholder(src: string): boolean {
  if (!src) return true;
  const trimmed = src.trim();
  if (trimmed === "" || trimmed === "#" || trimmed === "about:blank") return true;
  // Tiny inline data URIs are often 1x1 tracking pixels
  if (trimmed.startsWith("data:") && trimmed.length < 200) return true;
  return false;
}

/**
 * Extract article content and image URLs, then send the payload to the
 * service worker.
 */
function extractArticle(): void {
  // Clone the document so Readability can mutate it freely
  const clone = document.cloneNode(true) as Document;
  const reader = new Readability(clone);
  const article = reader.parse();

  if (!article || !article.content) {
    chrome.runtime.sendMessage({
      action: "convert-to-epub-error",
      message: "Could not extract article content from this page.",
    });
    return;
  }

  // Parse the extracted HTML to find all <img> elements
  const parser = new DOMParser();
  const doc = parser.parseFromString(article.content, "text/html");
  const imgs = doc.querySelectorAll("img");

  const imageUrls: string[] = [];
  const seen = new Set<string>();

  for (const img of imgs) {
    const url = resolveImageUrl(img as HTMLImageElement);
    if (url) {
      // Rewrite the src in the parsed DOM to the resolved absolute URL
      // so the service worker can match URLs in the HTML reliably
      img.setAttribute("src", url);
      // Remove srcset/data-src since we've resolved the best URL
      img.removeAttribute("srcset");
      img.removeAttribute("data-src");
      img.removeAttribute("data-lazy-src");

      if (!seen.has(url)) {
        seen.add(url);
        imageUrls.push(url);
      }
    } else {
      console.warn(
        "[arti-epub] Could not resolve image URL, skipping:",
        img.outerHTML
      );
    }
  }

  // Serialize the modified HTML back (with resolved src attributes)
  const body = doc.querySelector("body");
  const resolvedContent = body ? body.innerHTML : article.content;

  const payload: ArticlePayload = {
    title: article.title ?? "",
    author: article.byline ?? null,
    content: resolvedContent,
    imageUrls,
    sourceUrl: window.location.href,
  };

  chrome.runtime.sendMessage({ action: "convert-to-epub", payload });
}

// Run extraction immediately when the content script is injected.
extractArticle();
