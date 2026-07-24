import type { AuthorEvent, AuthorSession } from "./types.js";

export class MemoryAuthorStore {
  private readonly sessions = new Map<string, AuthorSession>();

  save(session: AuthorSession): void {
    this.sessions.set(session.id, structuredClone(session));
  }

  load(id: string): AuthorSession | undefined {
    const session = this.sessions.get(id);
    return session ? structuredClone(session) : undefined;
  }

  delete(id: string): void {
    this.sessions.delete(id);
  }
}

export class AuthorEventStream {
  private readonly listeners = new Set<(event: AuthorEvent) => void>();
  private readonly history: AuthorEvent[] = [];

  emit(event: AuthorEvent): void {
    this.history.push(event);
    for (const listener of this.listeners) listener(event);
  }

  subscribe(listener: (event: AuthorEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): AuthorEvent[] {
    return [...this.history];
  }
}
