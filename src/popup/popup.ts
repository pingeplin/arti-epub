import type { WorkerMessage, MetadataConfirmedMessage } from "../shared/types";

type Status = "idle" | "extracting" | "editing" | "fetching" | "building" | "done" | "error";

const RESTRICTED_PROTOCOLS = ["chrome:", "chrome-extension:", "about:", "devtools:", "edge:"];

document.addEventListener("DOMContentLoaded", async () => {
  const titlePreview = document.getElementById("title-preview")!;
  const convertBtn = document.getElementById("convert-btn") as HTMLButtonElement;
  const progressArea = document.getElementById("progress-area")!;
  const progressBarFill = document.getElementById("progress-bar-fill")!;
  const statusText = document.getElementById("status-text")!;
  const errorArea = document.getElementById("error-area")!;
  const metadataForm = document.getElementById("metadata-form")!;
  const metaTitle = document.getElementById("meta-title") as HTMLInputElement;
  const metaAuthor = document.getElementById("meta-author") as HTMLInputElement;
  const metaSourceUrl = document.getElementById("meta-source-url") as HTMLInputElement;
  const downloadBtn = document.getElementById("download-btn") as HTMLButtonElement;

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
    metadataForm.style.display = "none";
    convertBtn.style.display = "";
    convertBtn.disabled = false;
    downloadBtn.disabled = false;
    setStatus("error");
  }

  function showDone(filename: string): void {
    showProgress(`Downloaded: ${filename}`, 100);
    convertBtn.style.display = "";
    convertBtn.disabled = false;
    downloadBtn.disabled = false;
    setStatus("done");
  }

  convertBtn.addEventListener("click", async () => {
    if (status === "extracting" || status === "editing" || status === "fetching" || status === "building") {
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
        case "metadata-preview":
          setStatus("editing");
          metaTitle.value = msg.title;
          metaAuthor.value = msg.author;
          metaSourceUrl.value = msg.sourceUrl;
          metadataForm.style.display = "block";
          progressArea.style.display = "none";
          convertBtn.style.display = "none";
          break;

        case "progress":
          if (status === "editing") break;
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

    downloadBtn.onclick = () => {
      const confirmed: MetadataConfirmedMessage = {
        type: "metadata-confirmed",
        title: metaTitle.value,
        author: metaAuthor.value,
        sourceUrl: metaSourceUrl.value,
      };
      port.postMessage(confirmed);
      metadataForm.style.display = "none";
      downloadBtn.disabled = true;
      setStatus("fetching");
      showProgress("Fetching images...", 0);
    };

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
