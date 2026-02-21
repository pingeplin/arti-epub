import JSZip from "jszip";
import type {
  ArticlePayload,
  WorkerMessage,
  ProgressMessage,
  PopupMessage,
  MetadataPreviewMessage,
} from "../shared/types";

// ---------------------------------------------------------------------------
// MIME helpers
// ---------------------------------------------------------------------------

const EXT_TO_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

function mimeFromContentType(ct: string | null): string | null {
  if (!ct) return null;
  const mime = ct.split(";")[0].trim().toLowerCase();
  return mime.startsWith("image/") ? mime : null;
}

function mimeFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const dotIdx = pathname.lastIndexOf(".");
    if (dotIdx !== -1) {
      const ext = pathname.slice(dotIdx);
      return EXT_TO_MIME[ext] ?? "image/jpeg";
    }
  } catch {
    // invalid URL — fall through
  }
  return "image/jpeg";
}

function extensionForMime(mime: string): string {
  switch (mime) {
    case "image/png":
      return ".png";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    case "image/svg+xml":
      return ".svg";
    default:
      return ".jpg";
  }
}

// ---------------------------------------------------------------------------
// Filename sanitization
// ---------------------------------------------------------------------------

function sanitizeFilename(title: string): string {
  let name = title.replace(/[/\\:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
  if (!name) name = "article";
  if (name.length > 200) name = name.slice(0, 200).trim();
  return name;
}

// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Remove characters invalid in XML 1.0 (including surrogates and U+FFFE/FFFF). */
function stripInvalidXmlChars(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uD800-\uDFFF\uFFFE\uFFFF]/g, "");
}

/**
 * Map of common HTML named entities to their numeric equivalents.
 * XHTML only allows &amp; &lt; &gt; &quot; &apos; — all others must be numeric.
 */
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: "&#160;", ensp: "&#8194;", emsp: "&#8195;", thinsp: "&#8201;",
  mdash: "&#8212;", ndash: "&#8211;", lsquo: "&#8216;", rsquo: "&#8217;",
  ldquo: "&#8220;", rdquo: "&#8221;", bull: "&#8226;", hellip: "&#8230;",
  copy: "&#169;", reg: "&#174;", trade: "&#8482;", deg: "&#176;",
  plusmn: "&#177;", times: "&#215;", divide: "&#247;", micro: "&#181;",
  laquo: "&#171;", raquo: "&#187;", cent: "&#162;", pound: "&#163;",
  euro: "&#8364;", yen: "&#165;", sect: "&#167;", para: "&#182;",
  middot: "&#183;", frac12: "&#189;", frac14: "&#188;", frac34: "&#190;",
  iexcl: "&#161;", iquest: "&#191;", acute: "&#180;", cedil: "&#184;",
  uml: "&#168;", macr: "&#175;", ordf: "&#170;", ordm: "&#186;",
  sup1: "&#185;", sup2: "&#178;", sup3: "&#179;",
  Agrave: "&#192;", Aacute: "&#193;", Acirc: "&#194;", Atilde: "&#195;",
  Auml: "&#196;", Aring: "&#197;", AElig: "&#198;", Ccedil: "&#199;",
  Egrave: "&#200;", Eacute: "&#201;", Ecirc: "&#202;", Euml: "&#203;",
  Igrave: "&#204;", Iacute: "&#205;", Icirc: "&#206;", Iuml: "&#207;",
  Ntilde: "&#209;", Ograve: "&#210;", Oacute: "&#211;", Ocirc: "&#212;",
  Otilde: "&#213;", Ouml: "&#214;", Oslash: "&#216;", Ugrave: "&#217;",
  Uacute: "&#218;", Ucirc: "&#219;", Uuml: "&#220;", Yacute: "&#221;",
  szlig: "&#223;", agrave: "&#224;", aacute: "&#225;", acirc: "&#226;",
  atilde: "&#227;", auml: "&#228;", aring: "&#229;", aelig: "&#230;",
  ccedil: "&#231;", egrave: "&#232;", eacute: "&#233;", ecirc: "&#234;",
  euml: "&#235;", igrave: "&#236;", iacute: "&#237;", icirc: "&#238;",
  iuml: "&#239;", ntilde: "&#241;", ograve: "&#242;", oacute: "&#243;",
  ocirc: "&#244;", otilde: "&#245;", ouml: "&#246;", oslash: "&#248;",
  ugrave: "&#249;", uacute: "&#250;", ucirc: "&#251;", uuml: "&#252;",
  yacute: "&#253;", yuml: "&#255;", ETH: "&#208;", eth: "&#240;",
  THORN: "&#222;", thorn: "&#254;",
};

/** Convert named HTML entities to numeric references for XHTML validity. */
function replaceNamedEntities(html: string): string {
  // Preserve the 5 entities valid in XML: &amp; &lt; &gt; &quot; &apos;
  return html.replace(/&([a-zA-Z]+);/g, (match, name: string) => {
    if (name === "amp" || name === "lt" || name === "gt" || name === "quot" || name === "apos") {
      return match;
    }
    return NAMED_ENTITIES[name] ?? match;
  });
}

/** Escape bare ampersands that are not part of valid XML entities/refs. */
function escapeBareAmpersands(html: string): string {
  // Match & not followed by a valid entity ref (name; or #digits; or #xhex;)
  return html.replace(/&(?!(?:[a-zA-Z]+|#[0-9]+|#x[0-9a-fA-F]+);)/g, "&amp;");
}

// ---------------------------------------------------------------------------
// HTML → XHTML sanitization
// ---------------------------------------------------------------------------

const VOID_ELEMENTS =
  /(<(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b[^>]*?)\/?\s*>/gi;

const DISALLOWED_TAGS = ["video", "iframe", "audio", "canvas", "script"];

function htmlToXhtml(html: string): string {
  // Strip disallowed elements (including their content)
  let cleaned = html;
  for (const tag of DISALLOWED_TAGS) {
    // Remove elements with content
    const withContent = new RegExp(
      `<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>`,
      "gi",
    );
    cleaned = cleaned.replace(withContent, "");
    // Remove self-closing variants
    const selfClose = new RegExp(`<${tag}\\b[^>]*/?>`, "gi");
    cleaned = cleaned.replace(selfClose, "");
  }

  // Self-close void elements for XHTML validity
  cleaned = cleaned.replace(VOID_ELEMENTS, "$1/>");

  // Ensure unquoted attribute values are quoted
  cleaned = cleaned.replace(
    /(\s\w[\w-]*)=(?!")(?!')([^\s>"']+)/g,
    '$1="$2"',
  );

  // Convert named HTML entities to numeric references
  cleaned = replaceNamedEntities(cleaned);

  // Escape bare ampersands (not part of valid entity/char refs)
  cleaned = escapeBareAmpersands(cleaned);

  // Remove invalid XML characters
  cleaned = stripInvalidXmlChars(cleaned);

  return cleaned;
}

// ---------------------------------------------------------------------------
// Image fetching
// ---------------------------------------------------------------------------

interface FetchedImage {
  data: Uint8Array;
  mime: string;
  ext: string;
}

function decodeDataUri(dataUri: string): FetchedImage | null {
  const isBase64 = dataUri.includes(";base64,");
  const match = dataUri.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/);
  if (!match) return null;
  const mime = match[1] || "image/jpeg";
  const encoded = match[2];
  try {
    let bytes: Uint8Array;
    if (isBase64) {
      const binary = atob(encoded);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else {
      // Percent-encoded data URI (common for SVGs)
      const decoded = decodeURIComponent(encoded);
      const encoder = new TextEncoder();
      bytes = encoder.encode(decoded);
    }
    return { data: bytes, mime, ext: extensionForMime(mime) };
  } catch {
    return null;
  }
}

async function fetchImage(url: string): Promise<FetchedImage | null> {
  if (url.startsWith("data:")) {
    return decodeDataUri(url);
  }

  try {
    const response = await fetch(url);
    if (!response.ok) return null;

    const contentType = response.headers.get("Content-Type");
    const mime = mimeFromContentType(contentType) ?? mimeFromUrl(url);
    const buffer = await response.arrayBuffer();
    return {
      data: new Uint8Array(buffer),
      mime,
      ext: extensionForMime(mime),
    };
  } catch {
    // CORS or network failure — skip
    return null;
  }
}

// ---------------------------------------------------------------------------
// Image rewriting in HTML content
// ---------------------------------------------------------------------------

interface ImageEntry {
  originalSrc: string;
  relativePath: string;
  mime: string;
  data: Uint8Array;
}

function rewriteImageSrcs(
  html: string,
  imageMap: Map<string, { relativePath: string }>,
): string {
  return html.replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(.*?)\2/gi,
    (_match, prefix: string, quote: string, src: string) => {
      const entry = imageMap.get(src);
      if (entry) {
        return `${prefix}${quote}${entry.relativePath}${quote}`;
      }
      return `${prefix}${quote}${src}${quote}`;
    },
  );
}

function replaceFailedImages(
  html: string,
  failedUrls: Set<string>,
): string {
  return html.replace(
    /<img\b[^>]*?\bsrc\s*=\s*(["'])(.*?)\1[^>]*\/?>/gi,
    (match, _quote: string, src: string) => {
      if (failedUrls.has(src)) {
        return "[image unavailable]";
      }
      return match;
    },
  );
}

// ---------------------------------------------------------------------------
// EPUB assembly
// ---------------------------------------------------------------------------

function buildContainerXml(): string {
  return `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;
}

function buildContentOpf(
  title: string,
  author: string,
  uuid: string,
  sourceUrl: string,
  images: ImageEntry[],
): string {
  const isoDate = new Date().toISOString().split("T")[0];
  const isoTimestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

  const imageManifestItems = images
    .map(
      (img, i) =>
        `    <item id="img${i}" href="${img.relativePath}" media-type="${img.mime}"/>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:identifier id="uid">${uuid}</dc:identifier>
    <dc:language>en</dc:language>
    <dc:source>${escapeXml(sourceUrl)}</dc:source>
    <dc:date>${isoDate}</dc:date>
    <meta property="dcterms:modified">${isoTimestamp}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
${imageManifestItems}
  </manifest>
  <spine toc="ncx">
    <itemref idref="chapter"/>
  </spine>
</package>`;
}

function buildNavXhtml(title: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Table of Contents</title></head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>Table of Contents</h1>
      <ol>
        <li><a href="chapter.xhtml">${escapeXml(title)}</a></li>
      </ol>
    </nav>
  </body>
</html>`;
}

function buildTocNcx(title: string, uuid: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${uuid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
    <navPoint id="navpoint-1" playOrder="1">
      <navLabel><text>${escapeXml(title)}</text></navLabel>
      <content src="chapter.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`;
}

function buildChapterXhtml(title: string, sanitizedContent: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>${escapeXml(title)}</title></head>
  <body>
    <h1>${escapeXml(title)}</h1>
    ${sanitizedContent}
  </body>
</html>`;
}

// ---------------------------------------------------------------------------
// Progress helper
// ---------------------------------------------------------------------------

function sendProgress(
  port: chrome.runtime.Port | null,
  phase: ProgressMessage["phase"],
  current: number,
  total: number,
): void {
  if (!port) return;
  const msg: WorkerMessage = { type: "progress", phase, current, total };
  try {
    port.postMessage(msg);
  } catch {
    // Port disconnected — ignore
  }
}

function sendDone(port: chrome.runtime.Port | null, filename: string): void {
  if (!port) return;
  const msg: WorkerMessage = { type: "done", filename };
  try {
    port.postMessage(msg);
  } catch {
    // Port disconnected
  }
}

function sendError(port: chrome.runtime.Port | null, message: string): void {
  if (!port) return;
  const msg: WorkerMessage = { type: "error", message };
  try {
    port.postMessage(msg);
  } catch {
    // Port disconnected
  }
}

// ---------------------------------------------------------------------------
// Main conversion pipeline
// ---------------------------------------------------------------------------

async function convertToEpub(
  payload: ArticlePayload,
  port: chrome.runtime.Port | null,
): Promise<void> {
  const { author, content, imageUrls, sourceUrl } = payload;
  const title = payload.title || "Untitled Article";
  const uuid = `urn:uuid:${crypto.randomUUID()}`;
  const safeAuthor = author ?? "Unknown";

  // Phase 1: Fetching images (sequential)
  const totalImages = imageUrls.length;
  const imageMap = new Map<string, { relativePath: string }>();
  const images: ImageEntry[] = [];
  const failedUrls = new Set<string>();

  for (let i = 0; i < totalImages; i++) {
    sendProgress(port, "fetching-images", i + 1, totalImages);

    const url = imageUrls[i];
    const fetched = await fetchImage(url);

    if (fetched) {
      const relativePath = `images/img${i}${fetched.ext}`;
      imageMap.set(url, { relativePath });
      images.push({
        originalSrc: url,
        relativePath,
        mime: fetched.mime,
        data: fetched.data,
      });
    } else {
      failedUrls.add(url);
    }
  }

  // Phase 2: Building EPUB
  sendProgress(port, "building-epub", 0, 1);

  // Rewrite image sources and replace failed ones
  let processedContent = rewriteImageSrcs(content, imageMap);
  processedContent = replaceFailedImages(processedContent, failedUrls);

  // Sanitize HTML → XHTML
  const sanitizedContent = htmlToXhtml(processedContent);

  // Build ZIP
  const zip = new JSZip();

  // mimetype MUST be first, uncompressed
  zip.file("mimetype", "application/epub+zip", {
    compression: "STORE",
  });

  zip.file("META-INF/container.xml", buildContainerXml());
  zip.file(
    "OEBPS/content.opf",
    buildContentOpf(title, safeAuthor, uuid, sourceUrl, images),
  );
  zip.file("OEBPS/nav.xhtml", buildNavXhtml(title));
  zip.file("OEBPS/toc.ncx", buildTocNcx(title, uuid));
  zip.file("OEBPS/chapter.xhtml", buildChapterXhtml(title, sanitizedContent));

  // Add images
  for (const img of images) {
    zip.file(`OEBPS/${img.relativePath}`, img.data);
  }

  sendProgress(port, "building-epub", 1, 1);

  // Generate the zip as a base64 data URL (service workers lack URL.createObjectURL)
  const base64 = await zip.generateAsync({ type: "base64" });
  const dataUrl = `data:application/epub+zip;base64,${base64}`;

  // Trigger download
  const filename = `${sanitizeFilename(title)}.epub`;

  await chrome.downloads.download({
    url: dataUrl,
    filename,
  });

  sendDone(port, filename);
}

// ---------------------------------------------------------------------------
// Port-based connection (keep-alive + progress)
// ---------------------------------------------------------------------------

const activePorts = new Map<number, chrome.runtime.Port>();
const pendingPayloads = new Map<number, ArticlePayload>();

chrome.runtime.onConnect.addListener((port: chrome.runtime.Port) => {
  if (port.name !== "epub-conversion") return;

  // The popup sends a { tabId } message to identify which tab this port is for,
  // since popup ports have no sender.tab.
  port.onMessage.addListener((msg: PopupMessage) => {
    if ("tabId" in msg) {
      activePorts.set(msg.tabId, port);
    } else if (msg.type === "metadata-confirmed") {
      // Find the tabId for this port
      let portTabId: number | undefined;
      for (const [tid, p] of activePorts) {
        if (p === port) {
          portTabId = tid;
          break;
        }
      }
      if (portTabId === undefined) return;

      const payload = pendingPayloads.get(portTabId);
      if (!payload) return;
      pendingPayloads.delete(portTabId);

      // Merge edited metadata
      payload.title = msg.title;
      payload.author = msg.author;
      payload.sourceUrl = msg.sourceUrl;

      convertToEpub(payload, port).catch((err: unknown) => {
        const errMsg = err instanceof Error ? err.message : String(err);
        sendError(port, errMsg);
      });
    }
  });

  port.onDisconnect.addListener(() => {
    // Clean up by finding and removing this port from the map
    for (const [tabId, p] of activePorts) {
      if (p === port) {
        activePorts.delete(tabId);
        pendingPayloads.delete(tabId);
        break;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Message listener
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener(
  (
    message: { action: string; payload?: ArticlePayload; message?: string },
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: { success: boolean; error?: string }) => void,
  ): boolean => {
    const tabId = sender.tab?.id;
    const port = tabId !== undefined ? activePorts.get(tabId) ?? null : null;

    if (message.action === "convert-to-epub-error") {
      sendError(port, message.message ?? "Unknown error in content script");
      sendResponse({ success: false, error: message.message });
      return false;
    }

    if (message.action !== "convert-to-epub" || !message.payload) return false;

    const payload = message.payload;
    if (tabId !== undefined) {
      pendingPayloads.set(tabId, payload);
    }

    // Send metadata preview to popup for editing
    if (port) {
      const preview: MetadataPreviewMessage = {
        type: "metadata-preview",
        title: payload.title || "Untitled Article",
        author: payload.author ?? "",
        sourceUrl: payload.sourceUrl,
      };
      try {
        port.postMessage(preview);
      } catch {
        // Port disconnected
      }
    }

    sendResponse({ success: true });

    // Response sent synchronously
    return false;
  },
);
