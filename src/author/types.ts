export type AuthorSessionStatus = "active" | "applied" | "discarded" | "error";

export type AuthorEventType =
  | "session_started"
  | "message_sent"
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
  startedAt: number;
  finishedAt?: number;
  messages: AuthorMessage[];
  drafts: AuthorDraft[];
  deletions: AuthorDeletion[];
  events: AuthorEvent[];
  error?: string;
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
}

export interface AuthorTurn {
  message: string;
  drafts: AuthorDraft[];
  deletions: AuthorDeletion[];
}

export interface Author {
  complete(userText: string, history: AuthorMessage[], inventory: AuthorInventory): Promise<AuthorTurn>;
  dispose?(): void;
}
