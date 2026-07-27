import type Database from "better-sqlite3";
import { normalizeDocumentPath } from "./recommendations.js";
import type {
  Artifact,
  BootstrapExport,
  BootstrapExportCatalogItem,
  DiscussionReply,
  DiscussionReplyInput,
  DiscussionTopic,
  DiscussionTopicDetail,
  DiscussionTopicInput,
  Document,
  DocumentInput,
  DocumentKind,
  Inception,
  InceptionInput,
  InceptionStatus,
  InceptionUpdate,
  PrimerNote,
} from "./types.js";

type InceptionRow = {
  id: number;
  name: string;
  status: InceptionStatus;
  brief: string;
  target_workspace_path: string;
  primer_url: string;
  primer_user_id: string;
  primer_project_id: string;
  document_count: number;
  artifact_count: number;
  primer_note_count: number;
  latest_export_version: number | null;
  created_at: number;
  updated_at: number;
};

type DocumentRow = {
  id: number;
  inception_id: number;
  path: string;
  title: string;
  kind: DocumentKind;
  body: string;
  created_at: number;
  updated_at: number;
};

type ArtifactRow = {
  id: number;
  inception_id: number;
  filename: string;
  media_type: string;
  byte_size: number;
  note: string;
  stored_name: string;
  created_at: number;
};

type PrimerNoteRow = {
  id: number;
  inception_id: number;
  question: string;
  answer: string;
  project_id: string;
  evidence_json: string;
  created_at: number;
};

type DiscussionTopicRow = {
  id: number;
  inception_id: number;
  title: string;
  body: string;
  author_name: string;
  include_in_context: number;
  reply_count: number;
  created_at: number;
  updated_at: number;
};

type DiscussionReplyRow = {
  id: number;
  topic_id: number;
  inception_id: number;
  body: string;
  author_name: string;
  created_at: number;
};

type ExportRow = {
  id: number;
  inception_id: number;
  version: number;
  export_path: string;
  manifest_path: string;
  created_at: number;
  adopted_at: number | null;
  adopted_by: string;
  adoption_note: string;
};

const listSql = `
  SELECT
    i.id, i.name, i.status, i.brief, i.target_workspace_path,
    i.primer_url, i.primer_user_id, i.primer_project_id,
    i.created_at, i.updated_at,
    (SELECT COUNT(*) FROM documents d WHERE d.inception_id = i.id) AS document_count,
    (SELECT COUNT(*) FROM artifacts a WHERE a.inception_id = i.id) AS artifact_count,
    (SELECT COUNT(*) FROM primer_notes p WHERE p.inception_id = i.id) AS primer_note_count,
    (SELECT MAX(version) FROM bootstrap_exports e WHERE e.inception_id = i.id) AS latest_export_version
  FROM inceptions i
`;

export function listInceptions(db: Database.Database): Inception[] {
  const rows = db.prepare(`${listSql} ORDER BY i.updated_at DESC, i.id DESC`).all() as InceptionRow[];
  return rows.map(toInception);
}

export function getInception(db: Database.Database, id: number): Inception | undefined {
  const row = db.prepare(`${listSql} WHERE i.id = ?`).get(id) as InceptionRow | undefined;
  return row ? toInception(row) : undefined;
}

export function createInception(db: Database.Database, input: InceptionInput): Inception {
  const now = Date.now();
  const result = db.prepare(`
    INSERT INTO inceptions (
      name, status, brief, target_workspace_path,
      primer_url, primer_user_id, primer_project_id, created_at, updated_at
    ) VALUES (?, 'drafting', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.name.trim(),
    input.brief?.trim() ?? "",
    input.targetWorkspacePath?.trim() ?? "",
    input.primerUrl?.trim() ?? "",
    input.primerUserId?.trim() ?? "",
    input.primerProjectId?.trim() ?? "",
    now,
    now,
  );
  return getInception(db, Number(result.lastInsertRowid))!;
}

export function updateInception(
  db: Database.Database,
  id: number,
  input: InceptionUpdate,
): Inception | undefined {
  const current = getInception(db, id);
  if (!current) return undefined;
  db.prepare(`
    UPDATE inceptions SET
      name = ?,
      status = ?,
      brief = ?,
      target_workspace_path = ?,
      primer_url = ?,
      primer_user_id = ?,
      primer_project_id = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    input.name?.trim() ?? current.name,
    input.status ?? current.status,
    input.brief !== undefined ? input.brief : current.brief,
    input.targetWorkspacePath !== undefined ? input.targetWorkspacePath : current.targetWorkspacePath,
    input.primerUrl !== undefined ? input.primerUrl : current.primerUrl,
    input.primerUserId !== undefined ? input.primerUserId : current.primerUserId,
    input.primerProjectId !== undefined ? input.primerProjectId : current.primerProjectId,
    Date.now(),
    id,
  );
  return getInception(db, id);
}

export function deleteInception(db: Database.Database, id: number): boolean {
  return db.prepare("DELETE FROM inceptions WHERE id = ?").run(id).changes > 0;
}

export function listDocuments(db: Database.Database, inceptionId: number): Document[] {
  const rows = db.prepare(`
    SELECT * FROM documents WHERE inception_id = ? ORDER BY path ASC, id ASC
  `).all(inceptionId) as DocumentRow[];
  return rows.map(toDocument);
}

export function getDocument(db: Database.Database, id: number): Document | undefined {
  const row = db.prepare("SELECT * FROM documents WHERE id = ?").get(id) as DocumentRow | undefined;
  return row ? toDocument(row) : undefined;
}

export function getDocumentByPath(
  db: Database.Database,
  inceptionId: number,
  path: string,
): Document | undefined {
  const row = db.prepare(`
    SELECT * FROM documents WHERE inception_id = ? AND path = ?
  `).get(inceptionId, normalizeDocumentPath(path)) as DocumentRow | undefined;
  return row ? toDocument(row) : undefined;
}

export function createDocument(
  db: Database.Database,
  inceptionId: number,
  input: DocumentInput,
): Document {
  const now = Date.now();
  const path = normalizeDocumentPath(input.path);
  const result = db.prepare(`
    INSERT INTO documents (inception_id, path, title, kind, body, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    inceptionId,
    path,
    input.title.trim() || path,
    input.kind ?? "markdown",
    input.body ?? "",
    now,
    now,
  );
  touchInception(db, inceptionId);
  return getDocument(db, Number(result.lastInsertRowid))!;
}

export function upsertDocument(
  db: Database.Database,
  inceptionId: number,
  input: DocumentInput,
): Document {
  const path = normalizeDocumentPath(input.path);
  const existing = getDocumentByPath(db, inceptionId, path);
  if (!existing) return createDocument(db, inceptionId, { ...input, path });
  return updateDocument(db, existing.id, {
    title: input.title,
    kind: input.kind,
    body: input.body,
    path,
  })!;
}

export function updateDocument(
  db: Database.Database,
  id: number,
  input: { title?: string; kind?: DocumentKind; body?: string; path?: string },
): Document | undefined {
  const current = getDocument(db, id);
  if (!current) return undefined;
  const path = input.path !== undefined ? normalizeDocumentPath(input.path) : current.path;
  db.prepare(`
    UPDATE documents SET path = ?, title = ?, kind = ?, body = ?, updated_at = ? WHERE id = ?
  `).run(
    path,
    input.title?.trim() || current.title,
    input.kind ?? current.kind,
    input.body !== undefined ? input.body : current.body,
    Date.now(),
    id,
  );
  touchInception(db, current.inceptionId);
  return getDocument(db, id);
}

export function deleteDocument(db: Database.Database, id: number): boolean {
  const current = getDocument(db, id);
  if (!current) return false;
  const ok = db.prepare("DELETE FROM documents WHERE id = ?").run(id).changes > 0;
  if (ok) touchInception(db, current.inceptionId);
  return ok;
}

export function deleteDocumentByPath(
  db: Database.Database,
  inceptionId: number,
  path: string,
): boolean {
  const current = getDocumentByPath(db, inceptionId, path);
  if (!current) return false;
  return deleteDocument(db, current.id);
}

export function listArtifacts(db: Database.Database, inceptionId: number): Artifact[] {
  const rows = db.prepare(`
    SELECT * FROM artifacts WHERE inception_id = ? ORDER BY created_at DESC, id DESC
  `).all(inceptionId) as ArtifactRow[];
  return rows.map(toArtifact);
}

export function getArtifact(db: Database.Database, id: number): Artifact | undefined {
  const row = db.prepare("SELECT * FROM artifacts WHERE id = ?").get(id) as ArtifactRow | undefined;
  return row ? toArtifact(row) : undefined;
}

export function createArtifact(
  db: Database.Database,
  inceptionId: number,
  input: {
    filename: string;
    mediaType?: string;
    byteSize: number;
    note?: string;
    storedName: string;
  },
): Artifact {
  const now = Date.now();
  const result = db.prepare(`
    INSERT INTO artifacts (
      inception_id, filename, media_type, byte_size, note, stored_name, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    inceptionId,
    input.filename.trim(),
    input.mediaType?.trim() || "application/octet-stream",
    input.byteSize,
    input.note?.trim() ?? "",
    input.storedName,
    now,
  );
  touchInception(db, inceptionId);
  return getArtifact(db, Number(result.lastInsertRowid))!;
}

export function deleteArtifact(db: Database.Database, id: number): Artifact | undefined {
  const current = getArtifact(db, id);
  if (!current) return undefined;
  db.prepare("DELETE FROM artifacts WHERE id = ?").run(id);
  touchInception(db, current.inceptionId);
  return current;
}

export function listPrimerNotes(db: Database.Database, inceptionId: number): PrimerNote[] {
  const rows = db.prepare(`
    SELECT * FROM primer_notes WHERE inception_id = ? ORDER BY created_at DESC, id DESC
  `).all(inceptionId) as PrimerNoteRow[];
  return rows.map(toPrimerNote);
}

export function createPrimerNote(
  db: Database.Database,
  inceptionId: number,
  input: { question: string; answer: string; projectId?: string; evidenceJson?: string },
): PrimerNote {
  const now = Date.now();
  const result = db.prepare(`
    INSERT INTO primer_notes (
      inception_id, question, answer, project_id, evidence_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    inceptionId,
    input.question.trim(),
    input.answer,
    input.projectId?.trim() ?? "",
    input.evidenceJson ?? "[]",
    now,
  );
  touchInception(db, inceptionId);
  const row = db.prepare("SELECT * FROM primer_notes WHERE id = ?").get(Number(result.lastInsertRowid)) as PrimerNoteRow;
  return toPrimerNote(row);
}

export function deletePrimerNote(db: Database.Database, id: number): boolean {
  const row = db.prepare("SELECT * FROM primer_notes WHERE id = ?").get(id) as PrimerNoteRow | undefined;
  if (!row) return false;
  db.prepare("DELETE FROM primer_notes WHERE id = ?").run(id);
  touchInception(db, row.inception_id);
  return true;
}

const topicListSql = `
  SELECT
    t.*,
    (SELECT COUNT(*) FROM discussion_replies r WHERE r.topic_id = t.id) AS reply_count
  FROM discussion_topics t
`;

export function listDiscussionTopics(db: Database.Database, inceptionId: number): DiscussionTopic[] {
  const rows = db.prepare(`
    ${topicListSql}
    WHERE t.inception_id = ?
    ORDER BY t.created_at DESC, t.id DESC
  `).all(inceptionId) as DiscussionTopicRow[];
  return rows.map(toDiscussionTopic);
}

export function listDiscussionTopicDetails(
  db: Database.Database,
  inceptionId: number,
): DiscussionTopicDetail[] {
  const topics = listDiscussionTopics(db, inceptionId);
  return topics.map((topic) => ({
    ...topic,
    replies: listDiscussionReplies(db, topic.id),
  }));
}

/** Topics flagged for author inventory and bootstrap context (full thread). */
export function listContextDiscussions(
  db: Database.Database,
  inceptionId: number,
): DiscussionTopicDetail[] {
  return listDiscussionTopicDetails(db, inceptionId)
    .filter((topic) => topic.includeInContext);
}

export function getDiscussionTopic(db: Database.Database, id: number): DiscussionTopic | undefined {
  const row = db.prepare(`${topicListSql} WHERE t.id = ?`).get(id) as DiscussionTopicRow | undefined;
  return row ? toDiscussionTopic(row) : undefined;
}

export function createDiscussionTopic(
  db: Database.Database,
  inceptionId: number,
  input: DiscussionTopicInput,
): DiscussionTopic {
  const title = input.title.trim();
  if (!title) throw new Error("title is required");
  const now = Date.now();
  const result = db.prepare(`
    INSERT INTO discussion_topics (
      inception_id, title, body, author_name, include_in_context, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    inceptionId,
    title,
    input.body?.trim() ?? "",
    (input.authorName ?? "").trim() || "Anonymous",
    input.includeInContext ? 1 : 0,
    now,
    now,
  );
  touchInception(db, inceptionId);
  return getDiscussionTopic(db, Number(result.lastInsertRowid))!;
}

export function updateDiscussionTopic(
  db: Database.Database,
  id: number,
  input: Partial<DiscussionTopicInput>,
): DiscussionTopic | undefined {
  const current = getDiscussionTopic(db, id);
  if (!current) return undefined;
  const title = input.title !== undefined ? input.title.trim() : current.title;
  if (!title) throw new Error("title is required");
  const now = Date.now();
  db.prepare(`
    UPDATE discussion_topics
    SET title = ?, body = ?, author_name = ?, include_in_context = ?, updated_at = ?
    WHERE id = ?
  `).run(
    title,
    input.body !== undefined ? input.body.trim() : current.body,
    input.authorName !== undefined
      ? (input.authorName.trim() || "Anonymous")
      : current.authorName,
    input.includeInContext !== undefined
      ? (input.includeInContext ? 1 : 0)
      : (current.includeInContext ? 1 : 0),
    now,
    id,
  );
  touchInception(db, current.inceptionId);
  return getDiscussionTopic(db, id);
}

export function deleteDiscussionTopic(db: Database.Database, id: number): boolean {
  const current = getDiscussionTopic(db, id);
  if (!current) return false;
  db.prepare("DELETE FROM discussion_topics WHERE id = ?").run(id);
  touchInception(db, current.inceptionId);
  return true;
}

export function listDiscussionReplies(db: Database.Database, topicId: number): DiscussionReply[] {
  const rows = db.prepare(`
    SELECT * FROM discussion_replies
    WHERE topic_id = ?
    ORDER BY created_at ASC, id ASC
  `).all(topicId) as DiscussionReplyRow[];
  return rows.map(toDiscussionReply);
}

export function getDiscussionReply(db: Database.Database, id: number): DiscussionReply | undefined {
  const row = db.prepare("SELECT * FROM discussion_replies WHERE id = ?").get(id) as DiscussionReplyRow | undefined;
  return row ? toDiscussionReply(row) : undefined;
}

export function createDiscussionReply(
  db: Database.Database,
  topicId: number,
  input: DiscussionReplyInput,
): DiscussionReply {
  const topic = getDiscussionTopic(db, topicId);
  if (!topic) throw new Error("Discussion topic not found");
  const body = input.body.trim();
  if (!body) throw new Error("body is required");
  const now = Date.now();
  const result = db.prepare(`
    INSERT INTO discussion_replies (
      topic_id, inception_id, body, author_name, created_at
    ) VALUES (?, ?, ?, ?, ?)
  `).run(
    topicId,
    topic.inceptionId,
    body,
    (input.authorName ?? "").trim() || "Anonymous",
    now,
  );
  db.prepare("UPDATE discussion_topics SET updated_at = ? WHERE id = ?").run(now, topicId);
  touchInception(db, topic.inceptionId);
  return getDiscussionReply(db, Number(result.lastInsertRowid))!;
}

export function updateDiscussionReply(
  db: Database.Database,
  id: number,
  input: Partial<DiscussionReplyInput>,
): DiscussionReply | undefined {
  const current = getDiscussionReply(db, id);
  if (!current) return undefined;
  const body = input.body !== undefined ? input.body.trim() : current.body;
  if (!body) throw new Error("body is required");
  db.prepare(`
    UPDATE discussion_replies
    SET body = ?, author_name = ?
    WHERE id = ?
  `).run(
    body,
    input.authorName !== undefined
      ? (input.authorName.trim() || "Anonymous")
      : current.authorName,
    id,
  );
  touchInception(db, current.inceptionId);
  return getDiscussionReply(db, id);
}

export function deleteDiscussionReply(db: Database.Database, id: number): boolean {
  const current = getDiscussionReply(db, id);
  if (!current) return false;
  db.prepare("DELETE FROM discussion_replies WHERE id = ?").run(id);
  touchInception(db, current.inceptionId);
  return true;
}

export function listExports(db: Database.Database, inceptionId: number): BootstrapExport[] {
  const rows = db.prepare(`
    SELECT * FROM bootstrap_exports WHERE inception_id = ? ORDER BY version DESC
  `).all(inceptionId) as ExportRow[];
  return rows.map(toExport);
}

export function listExportCatalog(
  db: Database.Database,
  filter: "all" | "available" | "adopted" | "new" = "all",
): BootstrapExportCatalogItem[] {
  const normalized = filter === "new" ? "available" : filter;
  const adoptionSql =
    normalized === "available"
      ? "AND e.adopted_at IS NULL"
      : normalized === "adopted"
        ? "AND e.adopted_at IS NOT NULL"
        : "";
  const rows = db.prepare(`
    SELECT e.*, i.name AS inception_name, i.brief AS inception_brief
    FROM bootstrap_exports e
    JOIN inceptions i ON i.id = e.inception_id
    WHERE 1 = 1 ${adoptionSql}
    ORDER BY e.created_at DESC, e.id DESC
  `).all() as Array<ExportRow & { inception_name: string; inception_brief: string }>;
  return rows.map((row) => ({
    ...toExport(row),
    inceptionName: row.inception_name,
    summary: (row.inception_brief ?? "").trim(),
  }));
}

export function getExport(db: Database.Database, id: number): BootstrapExport | undefined {
  const row = db.prepare("SELECT * FROM bootstrap_exports WHERE id = ?").get(id) as ExportRow | undefined;
  return row ? toExport(row) : undefined;
}

export function nextExportVersion(db: Database.Database, inceptionId: number): number {
  const row = db.prepare(`
    SELECT COALESCE(MAX(version), 0) AS version FROM bootstrap_exports WHERE inception_id = ?
  `).get(inceptionId) as { version: number };
  return row.version + 1;
}

export function createExportRecord(
  db: Database.Database,
  inceptionId: number,
  input: { version: number; exportPath: string; manifestPath: string },
): BootstrapExport {
  const now = Date.now();
  const result = db.prepare(`
    INSERT INTO bootstrap_exports (
      inception_id, version, export_path, manifest_path, created_at,
      adopted_at, adopted_by, adoption_note
    ) VALUES (?, ?, ?, ?, ?, NULL, '', '')
  `).run(inceptionId, input.version, input.exportPath, input.manifestPath, now);
  touchInception(db, inceptionId);
  return toExport(db.prepare("SELECT * FROM bootstrap_exports WHERE id = ?").get(Number(result.lastInsertRowid)) as ExportRow);
}

export function markExportAdopted(
  db: Database.Database,
  id: number,
  input: { adoptedBy?: string; adoptionNote?: string } = {},
): BootstrapExport | undefined {
  const current = getExport(db, id);
  if (!current) return undefined;
  const adoptedBy = input.adoptedBy?.trim() || current.adoptedBy || "helix";
  const adoptionNote = input.adoptionNote?.trim() ?? current.adoptionNote;
  db.prepare(`
    UPDATE bootstrap_exports
    SET adopted_at = ?, adopted_by = ?, adoption_note = ?
    WHERE id = ?
  `).run(Date.now(), adoptedBy, adoptionNote, id);
  touchInception(db, current.inceptionId);
  return getExport(db, id);
}

export function clearExportAdoption(db: Database.Database, id: number): BootstrapExport | undefined {
  const current = getExport(db, id);
  if (!current) return undefined;
  db.prepare(`
    UPDATE bootstrap_exports
    SET adopted_at = NULL, adopted_by = '', adoption_note = ''
    WHERE id = ?
  `).run(id);
  touchInception(db, current.inceptionId);
  return getExport(db, id);
}

function touchInception(db: Database.Database, id: number): void {
  db.prepare("UPDATE inceptions SET updated_at = ? WHERE id = ?").run(Date.now(), id);
}

function toInception(row: InceptionRow): Inception {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    brief: row.brief,
    targetWorkspacePath: row.target_workspace_path,
    primerUrl: row.primer_url,
    primerUserId: row.primer_user_id,
    primerProjectId: row.primer_project_id,
    documentCount: row.document_count,
    artifactCount: row.artifact_count,
    primerNoteCount: row.primer_note_count,
    latestExportVersion: row.latest_export_version ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDocument(row: DocumentRow): Document {
  return {
    id: row.id,
    inceptionId: row.inception_id,
    path: row.path,
    title: row.title,
    kind: row.kind,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toArtifact(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    inceptionId: row.inception_id,
    filename: row.filename,
    mediaType: row.media_type,
    byteSize: row.byte_size,
    note: row.note,
    storedName: row.stored_name,
    createdAt: row.created_at,
  };
}

function toPrimerNote(row: PrimerNoteRow): PrimerNote {
  return {
    id: row.id,
    inceptionId: row.inception_id,
    question: row.question,
    answer: row.answer,
    projectId: row.project_id,
    evidenceJson: row.evidence_json,
    createdAt: row.created_at,
  };
}

function toDiscussionTopic(row: DiscussionTopicRow): DiscussionTopic {
  return {
    id: row.id,
    inceptionId: row.inception_id,
    title: row.title,
    body: row.body,
    authorName: row.author_name,
    includeInContext: Boolean(row.include_in_context),
    replyCount: Number(row.reply_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDiscussionReply(row: DiscussionReplyRow): DiscussionReply {
  return {
    id: row.id,
    topicId: row.topic_id,
    inceptionId: row.inception_id,
    body: row.body,
    authorName: row.author_name,
    createdAt: row.created_at,
  };
}

function toExport(row: ExportRow): BootstrapExport {
  const adoptedAt = row.adopted_at == null ? null : Number(row.adopted_at);
  return {
    id: row.id,
    inceptionId: row.inception_id,
    version: row.version,
    exportPath: row.export_path,
    manifestPath: row.manifest_path,
    createdAt: row.created_at,
    adoptedAt,
    adoptedBy: row.adopted_by ?? "",
    adoptionNote: row.adoption_note ?? "",
    adoptionStatus: adoptedAt == null ? "available" : "adopted",
  };
}
