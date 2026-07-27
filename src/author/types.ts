export type AuthorSessionStatus = "active" | "applied" | "discarded" | "error";
export type AuthorTurnStatus = "idle" | "awaiting_model" | "ready";

export type AuthorEventType =
  | "session_started"
  | "message_sent"
  | "turn_started"
  | "assistant_delta"
  | "assistant_replied"
  | "draft_updated"
  | "deletion_updated"
  | "applied"
  | "error";

export interface AuthorEvent {
  ts: number;
  type: AuthorEventType;
  summary: string;
  details?: Record<string, unknown>;
}

export interface AuthorMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AuthorDraft {
  path: string;
  title: string;
  content: string;
}

export interface AuthorDeletion {
  path: string;
}

export interface AuthorSession {
  id: string;
  inceptionId: number;
  status: AuthorSessionStatus;
  /** Per-turn progress while session.status is active. */
  turnStatus: AuthorTurnStatus;
  startedAt: number;
  finishedAt?: number;
  messages: AuthorMessage[];
  drafts: AuthorDraft[];
  deletions: AuthorDeletion[];
  events: AuthorEvent[];
  error?: string;
  /** Partial assistant text while streaming a turn. */
  streamingText?: string;
}

export interface DocumentInventoryItem {
  path: string;
  title: string;
  bodyPreview: string;
}

export interface AuthorInventory {
  inceptionName: string;
  brief: string;
  primerUrl: string;
  documents: DocumentInventoryItem[];
  recommendations: Array<{ path: string; title: string; description: string }>;
  primerNotes: Array<{ question: string; answerPreview: string }>;
  /** Human discussion topics explicitly marked includeInContext (full thread). */
  discussions: Array<{
    title: string;
    authorName: string;
    bodyPreview: string;
    replies: Array<{ authorName: string; bodyPreview: string }>;
  }>;
}

export interface AuthorTurn {
  message: string;
  drafts: AuthorDraft[];
  deletions: AuthorDeletion[];
  warnings?: string[];
}

export interface AuthorCompleteOptions {
  onDelta?: (chunk: string, accumulated: string) => void;
}

export interface Author {
  complete(
    userText: string,
    history: AuthorMessage[],
    inventory: AuthorInventory,
    opts?: AuthorCompleteOptions,
  ): Promise<AuthorTurn>;
  dispose?(): void;
}

export type AuthorMode = "openrouter" | "fake";
