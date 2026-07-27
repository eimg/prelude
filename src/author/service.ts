import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { RECOMMENDED_DOCUMENTS } from "../recommendations.js";
import {
  deleteDocumentByPath,
  getInception,
  listContextDiscussions,
  listDocuments,
  listPrimerNotes,
  upsertDocument,
} from "../store.js";
import { AuthorEventStream, MemoryAuthorStore } from "./store.js";
import type {
  Author,
  AuthorEvent,
  AuthorInventory,
  AuthorSession,
} from "./types.js";

export class AuthorService {
  private readonly store = new MemoryAuthorStore();
  private readonly authors = new Map<string, Author>();
  private readonly streams = new Map<string, AuthorEventStream>();
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly db: Database.Database,
    private readonly createAuthor: () => Author,
  ) {}

  startSession(inceptionId: number, prompt: string): {
    id: string;
    eventStream: AuthorEventStream;
    promise: Promise<AuthorSession>;
  } {
    if (!getInception(this.db, inceptionId)) throw new Error("Inception not found");
    const id = randomUUID();
    const eventStream = this.streamFor(id);
    this.authors.set(id, this.createAuthor());

    const session: AuthorSession = {
      id,
      inceptionId,
      status: "active",
      turnStatus: "idle",
      startedAt: Date.now(),
      messages: [],
      drafts: [],
      deletions: [],
      events: [],
    };
    this.pushEvent(session, {
      ts: Date.now(),
      type: "session_started",
      summary: "Author session started",
    });
    this.store.save(session);
    eventStream.emit(session.events[0]!);

    const promise = this.runTurn(session, prompt, eventStream);
    return { id, eventStream, promise };
  }

  eventStreamFor(id: string): AuthorEventStream | undefined {
    return this.streams.get(id);
  }

  async sendMessage(id: string, content: string): Promise<AuthorSession> {
    const session = this.store.load(id);
    if (!session) throw new Error("Author session not found");
    if (session.status !== "active") throw new Error(`Session is ${session.status}, not active`);
    if (this.inFlight.has(id) || session.turnStatus === "awaiting_model") {
      throw new Error("Author is still generating a reply — wait for this turn to finish");
    }
    return this.runTurn(session, content, this.streamFor(id));
  }

  applySession(id: string): AuthorSession {
    const session = this.store.load(id);
    if (!session) throw new Error("Author session not found");
    if (session.turnStatus === "awaiting_model") {
      throw new Error("Author is still generating — wait before applying");
    }
    if (session.drafts.length === 0 && session.deletions.length === 0) {
      throw new Error("No changes to apply");
    }

    const written: string[] = [];
    const deleted: string[] = [];
    for (const draft of session.drafts) {
      upsertDocument(this.db, session.inceptionId, {
        path: draft.path,
        title: draft.title,
        body: draft.content,
        kind: "markdown",
      });
      written.push(draft.path);
    }
    for (const deletion of session.deletions) {
      if (deleteDocumentByPath(this.db, session.inceptionId, deletion.path)) {
        deleted.push(deletion.path);
      }
    }

    session.status = "applied";
    session.turnStatus = "idle";
    session.finishedAt = Date.now();
    const parts: string[] = [];
    if (written.length) parts.push(`wrote ${written.length}`);
    if (deleted.length) parts.push(`deleted ${deleted.length}`);
    const event: AuthorEvent = {
      ts: Date.now(),
      type: "applied",
      summary: `Applied (${parts.join(", ")})`,
      details: { written, deleted },
    };
    this.pushEvent(session, event);
    this.streamFor(id).emit(event);
    this.store.save(session);
    this.closeSession(id);
    return session;
  }

  discardSession(id: string): AuthorSession {
    const session = this.store.load(id);
    if (!session) throw new Error("Author session not found");
    session.status = "discarded";
    session.turnStatus = "idle";
    session.finishedAt = Date.now();
    this.store.save(session);
    this.closeSession(id);
    return session;
  }

  getSession(id: string): AuthorSession | undefined {
    return this.store.load(id);
  }

  private async runTurn(
    session: AuthorSession,
    userText: string,
    eventStream: AuthorEventStream,
  ): Promise<AuthorSession> {
    if (this.inFlight.has(session.id)) {
      throw new Error("Author is still generating a reply — wait for this turn to finish");
    }
    this.inFlight.add(session.id);

    session.messages.push({ role: "user", content: userText });
    session.turnStatus = "awaiting_model";
    session.streamingText = "";
    session.error = undefined;
    const sent: AuthorEvent = {
      ts: Date.now(),
      type: "message_sent",
      summary: userText.slice(0, 120),
    };
    this.pushEvent(session, sent);
    eventStream.emit(sent);

    const started: AuthorEvent = {
      ts: Date.now(),
      type: "turn_started",
      summary: "Waiting for author model…",
    };
    this.pushEvent(session, started);
    eventStream.emit(started);
    this.store.save(session);

    try {
      const author = this.authors.get(session.id) ?? this.createAuthor();
      this.authors.set(session.id, author);
      const inventory = this.inventoryFor(session.inceptionId);
      let lastDeltaEmit = 0;
      const turn = await author.complete(userText, session.messages.slice(0, -1), inventory, {
        onDelta: (_chunk, accumulated) => {
          session.streamingText = accumulated;
          const now = Date.now();
          // Throttle live stream updates so the UI stays responsive.
          if (now - lastDeltaEmit < 120 && accumulated.length < 4_000) return;
          lastDeltaEmit = now;
          const deltaEvent: AuthorEvent = {
            ts: now,
            type: "assistant_delta",
            summary: accumulated.slice(-160),
            details: { length: accumulated.length },
          };
          // Do not persist every delta into the session event log — only stream live.
          eventStream.emit(deltaEvent);
          this.store.save(session);
        },
      });

      session.messages.push({ role: "assistant", content: turn.message });
      session.streamingText = undefined;
      // Always replace proposals so Apply cannot keep stale drafts from an earlier turn.
      session.drafts = turn.drafts;
      session.deletions = turn.deletions;

      if (turn.drafts.length > 0) {
        const draftEvent: AuthorEvent = {
          ts: Date.now(),
          type: "draft_updated",
          summary: `Proposed ${turn.drafts.length} document draft(s)`,
          details: { paths: turn.drafts.map((draft) => draft.path) },
        };
        this.pushEvent(session, draftEvent);
        eventStream.emit(draftEvent);
      }
      if (turn.deletions.length > 0) {
        const deletionEvent: AuthorEvent = {
          ts: Date.now(),
          type: "deletion_updated",
          summary: `Proposed ${turn.deletions.length} deletion(s)`,
          details: { paths: turn.deletions.map((item) => item.path) },
        };
        this.pushEvent(session, deletionEvent);
        eventStream.emit(deletionEvent);
      }

      const warningText = turn.warnings?.length
        ? ` · ${turn.warnings.length} warning(s)`
        : "";
      const replied: AuthorEvent = {
        ts: Date.now(),
        type: "assistant_replied",
        summary: `${turn.message.slice(0, 160)}${warningText}`,
        details: {
          draftCount: turn.drafts.length,
          deletionCount: turn.deletions.length,
          warnings: turn.warnings ?? [],
        },
      };
      this.pushEvent(session, replied);
      eventStream.emit(replied);
      session.turnStatus = "ready";
      this.store.save(session);
      return session;
    } catch (error) {
      session.status = "error";
      session.turnStatus = "idle";
      session.finishedAt = Date.now();
      session.streamingText = undefined;
      session.error = error instanceof Error ? error.message : String(error);
      const failed: AuthorEvent = {
        ts: Date.now(),
        type: "error",
        summary: session.error,
      };
      this.pushEvent(session, failed);
      eventStream.emit(failed);
      this.store.save(session);
      this.closeSession(session.id);
      return session;
    } finally {
      this.inFlight.delete(session.id);
    }
  }

  private inventoryFor(inceptionId: number): AuthorInventory {
    const inception = getInception(this.db, inceptionId)!;
    const documents = listDocuments(this.db, inceptionId);
    const primerNotes = listPrimerNotes(this.db, inceptionId);
    const discussions = listContextDiscussions(this.db, inceptionId);
    return {
      inceptionName: inception.name,
      brief: inception.brief,
      primerUrl: inception.primerUrl,
      documents: documents.map((doc) => ({
        path: doc.path,
        title: doc.title,
        bodyPreview: doc.body.slice(0, 240),
      })),
      recommendations: RECOMMENDED_DOCUMENTS,
      primerNotes: primerNotes.map((note) => ({
        question: note.question,
        answerPreview: note.answer.slice(0, 240),
      })),
      discussions: discussions.map((topic) => ({
        title: topic.title,
        authorName: topic.authorName,
        bodyPreview: topic.body.slice(0, 240),
        replies: topic.replies.map((reply) => ({
          authorName: reply.authorName,
          bodyPreview: reply.body.slice(0, 240),
        })),
      })),
    };
  }

  private pushEvent(session: AuthorSession, event: AuthorEvent): void {
    session.events.push(event);
  }

  private streamFor(id: string): AuthorEventStream {
    let stream = this.streams.get(id);
    if (!stream) {
      stream = new AuthorEventStream();
      this.streams.set(id, stream);
    }
    return stream;
  }

  private closeSession(id: string): void {
    const author = this.authors.get(id);
    author?.dispose?.();
    this.authors.delete(id);
    this.inFlight.delete(id);
  }
}
