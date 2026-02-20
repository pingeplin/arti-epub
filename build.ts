import { copyFileSync, mkdirSync } from "fs";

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
mkdirSync("dist/popup", { recursive: true });
copyFileSync("src/popup/popup.html", "dist/popup/popup.html");
copyFileSync("manifest.json", "dist/manifest.json");

console.log("Build complete → dist/");
