import type { AuthorDeletion, AuthorDraft, AuthorTurn } from "./types.js";
import { normalizeDocumentPath } from "../recommendations.js";

export function parseAuthorResponse(text: string): AuthorTurn | undefined {
  const jsonText = extractJsonObject(text);
  if (!jsonText) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return undefined;
  }

  if (!parsed || typeof parsed !== "object") return undefined;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.message !== "string" || !obj.message.trim()) return undefined;

  const drafts: AuthorDraft[] = [];
  if (Array.isArray(obj.drafts)) {
    for (const item of obj.drafts) {
      const draft = normalizeDraft(item);
      if (draft) drafts.push(draft);
    }
  }

  const deletions: AuthorDeletion[] = [];
  if (Array.isArray(obj.deletions)) {
    for (const item of obj.deletions) {
      const deletion = normalizeDeletion(item);
      if (deletion) deletions.push(deletion);
    }
  }

  return { message: obj.message.trim(), drafts, deletions };
}

function extractJsonObject(text: string): string | undefined {
  const start = text.indexOf("{");
  if (start === -1) return undefined;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

function normalizeDraft(item: unknown): AuthorDraft | undefined {
  if (!item || typeof item !== "object") return undefined;
  const d = item as Record<string, unknown>;
  if (typeof d.path !== "string" || !d.path.trim()) return undefined;
  if (typeof d.content !== "string") return undefined;
  let path: string;
  try {
    path = normalizeDocumentPath(d.path);
  } catch {
    return undefined;
  }
  const title = typeof d.title === "string" && d.title.trim()
    ? d.title.trim()
    : path.split("/").at(-1)?.replace(/\.md$/i, "") || path;
  return { path, title, content: d.content };
}

function normalizeDeletion(item: unknown): AuthorDeletion | undefined {
  if (!item || typeof item !== "object") return undefined;
  const d = item as Record<string, unknown>;
  if (typeof d.path !== "string" || !d.path.trim()) return undefined;
  try {
    return { path: normalizeDocumentPath(d.path) };
  } catch {
    return undefined;
  }
}
