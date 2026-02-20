import type { WorkerMessage } from "../shared/types";

type Status = "idle" | "extracting" | "fetching" | "building" | "done" | "error";

const RESTRICTED_PROTOCOLS = ["chrome:", "chrome-extension:", "about:", "devtools:", "edge:"];

document.addEventListener("DOMContentLoaded", async () => {
  const titlePreview = document.getElementById("title-preview")!;
  const convertBtn = document.getElementById("convert-btn") as HTMLButtonElement;
  const progressArea = document.getElementById("progress-area")!;
  const progressBarFill = document.getElementById("progress-bar-fill")!;
  const statusText = document.getElementById("status-text")!;
  const errorArea = document.getElementById("error-area")!;

  let status: Status = "idle";

  // Load the active tab title on open
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.url || RESTRICTED_PROTOCOLS.some((p) => tab.url!.startsWith(p))) {
    titlePreview.textContent = "This page cannot be converted.";
    convertBtn.disabled = true;
    return;
  }

  titlePreview.textContent = tab.title || tab.url;

  function setStatus(newStatus: Status): void {
    status = newStatus;
  }

  function showProgress(text: string, percent: number): void {
    progressArea.style.display = "block";
    errorArea.style.display = "none";
    statusText.textContent = text;
    progressBarFill.style.width = `${Math.round(percent)}%`;
  }

  function showError(message: string): void {
    errorArea.style.display = "block";
    errorArea.textContent = message;
    progressArea.style.display = "none";
    convertBtn.disabled = false;
    setStatus("error");
  }

  function showDone(filename: string): void {
    showProgress(`Downloaded: ${filename}`, 100);
    convertBtn.disabled = false;
    setStatus("done");
  }

  convertBtn.addEventListener("click", async () => {
    if (status === "extracting" || status === "fetching" || status === "building") {
      return;
    }

    convertBtn.disabled = true;
    errorArea.style.display = "none";
    setStatus("extracting");
    showProgress("Extracting article...", 0);

    // Open a keep-alive port to the background service worker
    const port = chrome.runtime.connect({ name: "epub-conversion" });
    // Tell the service worker which tab this conversion is for
    port.postMessage({ tabId: tab.id });

    let finished = false;

    port.onMessage.addListener((msg: WorkerMessage) => {
      switch (msg.type) {
        case "progress":
          switch (msg.phase) {
            case "extracting":
              setStatus("extracting");
              showProgress("Extracting article...", 0);
              break;
            case "fetching-images":
              setStatus("fetching");
              showProgress(
                `Fetching images (${msg.current}/${msg.total})...`,
                msg.total > 0 ? (msg.current / msg.total) * 80 : 0,
              );
              break;
            case "building-epub":
              setStatus("building");
              showProgress("Building EPUB...", 90);
              break;
          }
          break;

        case "done":
          finished = true;
          showDone(msg.filename);
          port.disconnect();
          break;

        case "error":
          finished = true;
          showError(msg.message);
          port.disconnect();
          break;
      }
    });

    port.onDisconnect.addListener(() => {
      if (!finished) {
        showError("Connection to background worker lost.");
      }
    });

    // Inject the content script to extract the article
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id! },
        files: ["content/content.js"],
      });
    } catch (err) {
      showError(`Failed to inject content script: ${(err as Error).message}`);
      port.disconnect();
    }
  });
});
