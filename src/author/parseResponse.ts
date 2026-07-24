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
  const warnings: string[] = [];
  let rawDraftCount = 0;
  if (Array.isArray(obj.drafts)) {
    rawDraftCount = obj.drafts.length;
    for (const item of obj.drafts) {
      const draft = normalizeDraft(item);
      if (draft) drafts.push(draft);
      else warnings.push("Skipped an invalid document draft (path/content)");
    }
  }

  const deletions: AuthorDeletion[] = [];
  let rawDeletionCount = 0;
  if (Array.isArray(obj.deletions)) {
    rawDeletionCount = obj.deletions.length;
    for (const item of obj.deletions) {
      const deletion = normalizeDeletion(item);
      if (deletion) deletions.push(deletion);
      else warnings.push("Skipped an invalid deletion path");
    }
  }

  if (rawDraftCount > 0 && drafts.length === 0) {
    warnings.push("All proposed drafts were invalid and were dropped");
  }
  if (rawDeletionCount > 0 && deletions.length === 0) {
    warnings.push("All proposed deletions were invalid and were dropped");
  }

  return {
    message: obj.message.trim(),
    drafts,
    deletions,
    warnings: warnings.length ? warnings : undefined,
  };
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
