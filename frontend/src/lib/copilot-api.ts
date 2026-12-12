import { api } from "@/lib/api";

export type CopilotPreviewRow = { label: string; value: string };

/** A write the assistant has prepared. Nothing is saved until confirmProposal. */
export type CopilotProposal = {
  proposalId: string;
  tool: string;
  preview: {
    title: string;
    rows: CopilotPreviewRow[];
    note?: string;
  };
};

/** A report the assistant built, offered to the user as a download button. */
export type CopilotDownload = {
  /** Path under /api, fetched with the user's session. */
  url: string;
  filename: string;
  label: string;
  format: "xlsx" | "pdf";
  period: string;
};

/** A screen the assistant was asked to open. */
export type CopilotNavigation = { href: string; label: string };

export type CopilotChatResponse = {
  conversationId: string;
  title: string;
  reply: string;
  /**
   * Urdu-script version of `reply`, when the assistant answered in Roman Urdu.
   * Spoken instead of `reply` so the Urdu voice pronounces it properly —
   * reading Latin letters is what made earlier attempts sound wrong.
   */
  speech?: string;
  downloads?: CopilotDownload[];
  navigation?: CopilotNavigation | null;
  proposal: CopilotProposal | null;
  usage: { inputTokens: number; outputTokens: number };
};

export type CopilotMessage = {
  role: "user" | "assistant";
  text: string;
  createdAt: string;
};

export type CopilotConversation = {
  id: string;
  title: string;
  messages: CopilotMessage[];
  pendingProposal: CopilotProposal | null;
};

export type CopilotStatus = {
  configured: boolean;
  model: string;
  /** True when the server has Piper installed and can return neural audio. */
  neuralVoice: boolean;
  /**
   * Whether splitting a reply into sentences is worth it. False on serverless,
   * where each request pays a fresh connection, so the whole reply goes at once.
   */
  chunkSpeech?: boolean;
};

export async function getCopilotStatus() {
  const { data } = await api.get<CopilotStatus>("/copilot/status");
  return data;
}

export async function sendCopilotMessage(input: {
  message: string;
  conversationId?: string | null;
  pageContext?: string | null;
}) {
  const { data } = await api.post<CopilotChatResponse>("/copilot/chat", input);
  return data;
}

/** `force` re-submits past the same-day duplicate guard after the user agrees. */
export async function confirmCopilotProposal(input: {
  conversationId: string;
  proposalId: string;
  force?: boolean;
}) {
  const { data } = await api.post<{
    saved: boolean;
    summary: string;
    resultType: string;
    resultId: string | null;
  }>("/copilot/confirm", input);
  return data;
}

export async function cancelCopilotProposal(input: {
  conversationId: string;
  proposalId: string;
}) {
  const { data } = await api.post<{ cancelled: boolean; summary?: string }>(
    "/copilot/cancel",
    input
  );
  return data;
}

/**
 * Neural speech for one reply. Returns a playable blob URL, or null when the
 * server has no Piper installed so the caller can fall back to browser speech.
 */
export async function fetchCopilotSpeech(text: string, signal?: AbortSignal) {
  // Synthesis occasionally fails — a dropped socket to the voice service, or a
  // cold serverless instance. One retry turns almost all of those into a
  // normal reply instead of a jarring switch to the browser's own voice.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { data } = await api.post<Blob>(
        "/copilot/speak",
        { text },
        { responseType: "blob", signal, timeout: 30_000 }
      );
      return URL.createObjectURL(data);
    } catch (err) {
      if (signal?.aborted) return null;
      // A missing engine will fail the same way every time; only transient
      // failures are worth a second go.
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 503 && attempt === 0) return null;
      if (attempt === 1) return null;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
  return null;
}

/**
 * Fetches a built report and hands it to the browser's downloader.
 *
 * Goes through axios rather than a plain link so the request carries the same
 * auth header as every other call — a bare <a href> would not.
 */
export async function downloadCopilotReport(download: CopilotDownload) {
  const { data } = await api.get<Blob>(download.url, {
    responseType: "blob",
    timeout: 120_000,
  });
  const url = URL.createObjectURL(data);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = download.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // Revoking straight away can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

export async function listCopilotConversations() {
  const { data } = await api.get<{
    conversations: Array<{ id: string; title: string; updatedAt: string }>;
  }>("/copilot/conversations");
  return data.conversations;
}

export async function getCopilotConversation(id: string) {
  const { data } = await api.get<CopilotConversation>(`/copilot/conversations/${id}`);
  return data;
}

export async function deleteCopilotConversation(id: string) {
  await api.delete(`/copilot/conversations/${id}`);
}
