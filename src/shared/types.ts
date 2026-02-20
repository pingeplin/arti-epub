export interface ArticlePayload {
  title: string;
  author: string | null;
  content: string; // HTML string from Readability.js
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
