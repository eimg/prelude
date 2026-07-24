import express, { type Express } from "express";
import type { Server } from "node:http";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { AuthorService, createDefaultAuthor, resolveAuthorMode, type Author } from "./author/index.js";
import { exportBootstrap } from "./bootstrap.js";
import { resolveDataDir } from "./db.js";
import {
  askPrimer,
  checkPrimerHealth,
  listPrimerAccounts,
  normalizePrimerUrl,
  PrimerClientError,
  type FetchFn,
} from "./primer.js";
import { RECOMMENDED_DOCUMENTS, normalizeDocumentPath } from "./recommendations.js";
import {
  createArtifact,
  createDocument,
  createInception,
  createPrimerNote,
  deleteArtifact,
  deleteDocument,
  deleteInception,
  deletePrimerNote,
  getInception,
  listArtifacts,
  listDocuments,
  listExports,
  listInceptions,
  listPrimerNotes,
  updateDocument,
  updateInception,
} from "./store.js";
import { DEFAULT_PRIMER_URL, type DocumentKind, type InceptionStatus } from "./types.js";

const bundledReactDir = join(dirname(fileURLToPath(import.meta.url)), "react");
const reactDir = existsSync(bundledReactDir)
  ? bundledReactDir
  : resolve(process.cwd(), "dist/react");
const reactIndex = existsSync(join(reactDir, "index.html"))
  ? join(reactDir, "index.html")
  : resolve(process.cwd(), "web/index.html");

const documentKinds = new Set<DocumentKind>(["markdown", "text", "link"]);
const inceptionStatuses = new Set<InceptionStatus>(["drafting", "accepted", "exported"]);
const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;

export function createApp({
  db,
  fetchFn = fetch,
  dataDir = resolveDataDir(),
  createAuthor = () => createDefaultAuthor(fetchFn),
}: {
  db: Database.Database;
  fetchFn?: FetchFn;
  dataDir?: string;
  createAuthor?: () => Author;
}): Express {
  const app = express();
  const authorService = new AuthorService(db, createAuthor);
  app.use(express.json({ limit: "6mb" }));
  app.use(express.static(reactDir, { index: false }));

  app.get("/api/health", (_req, res) => res.json({ ok: true, service: "prelude" }));
  app.get("/api/status", (_req, res) => {
    res.json({
      ok: true,
      service: "prelude",
      dataDir,
      exportsDir: join(dataDir, "exports"),
      defaultPrimerUrl: DEFAULT_PRIMER_URL,
      authorMode: resolveAuthorMode(),
      authorModel: process.env.PRELUDE_MODEL
        ?? process.env.HELIX_MODEL
        ?? "openrouter/xiaomi/mimo-v2.5-pro",
    });
  });
  app.get("/api/recommendations", (_req, res) => res.json(RECOMMENDED_DOCUMENTS));

  app.get("/api/inceptions", (_req, res) => res.json(listInceptions(db)));

  app.post("/api/inceptions", (req, res) => {
    const body = req.body as Record<string, unknown>;
    const name = text(body.name);
    if (!name) return res.status(400).json({ error: "name is required" });
    if (typeof body.primerUrl === "string" && body.primerUrl.trim()) {
      try {
        normalizePrimerUrl(body.primerUrl);
      } catch (error) {
        return res.status(400).json({ error: errorMessage(error) });
      }
    }
    res.status(201).json(createInception(db, {
      name,
      brief: text(body.brief) ?? text(body.prompt) ?? "",
      targetWorkspacePath: text(body.targetWorkspacePath) ?? "",
      primerUrl: text(body.primerUrl) ?? DEFAULT_PRIMER_URL,
      primerUserId: text(body.primerUserId) ?? "",
      primerProjectId: text(body.primerProjectId) ?? "",
    }));
  });

  app.get("/api/inceptions/:id", (req, res) => {
    const id = numberId(req.params.id);
    const inception = getInception(db, id);
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    res.json({
      inception,
      documents: listDocuments(db, id),
      artifacts: listArtifacts(db, id),
      primerNotes: listPrimerNotes(db, id),
      exports: listExports(db, id),
      recommendations: RECOMMENDED_DOCUMENTS,
      dataDir,
      exportsDir: join(dataDir, "exports"),
    });
  });

  app.patch("/api/inceptions/:id", (req, res) => {
    const id = numberId(req.params.id);
    const body = req.body as Record<string, unknown>;
    if (body.name !== undefined && !text(body.name)) {
      return res.status(400).json({ error: "name cannot be empty" });
    }
    if (body.status !== undefined && !parseStatus(body.status)) {
      return res.status(400).json({ error: "status must be drafting, accepted, or exported" });
    }
    if (body.primerUrl !== undefined && typeof body.primerUrl === "string" && body.primerUrl.trim()) {
      try {
        normalizePrimerUrl(body.primerUrl);
      } catch (error) {
        return res.status(400).json({ error: errorMessage(error) });
      }
    }
    const inception = updateInception(db, id, {
      name: text(body.name),
      status: parseStatus(body.status),
      brief: typeof body.brief === "string"
        ? body.brief
        : typeof body.prompt === "string"
          ? body.prompt
          : undefined,
      targetWorkspacePath: typeof body.targetWorkspacePath === "string" ? body.targetWorkspacePath : undefined,
      primerUrl: typeof body.primerUrl === "string" ? body.primerUrl : undefined,
      primerUserId: typeof body.primerUserId === "string" ? body.primerUserId : undefined,
      primerProjectId: typeof body.primerProjectId === "string" ? body.primerProjectId : undefined,
    });
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    res.json(inception);
  });

  app.delete("/api/inceptions/:id", (req, res) => {
    if (!deleteInception(db, numberId(req.params.id))) {
      return res.status(404).json({ error: "Inception not found" });
    }
    res.status(204).end();
  });

  app.post("/api/inceptions/:id/documents", (req, res) => {
    const inceptionId = numberId(req.params.id);
    if (!getInception(db, inceptionId)) return res.status(404).json({ error: "Inception not found" });
    const body = req.body as Record<string, unknown>;
    let path: string;
    try {
      path = typeof body.path === "string" && body.path.trim()
        ? normalizeDocumentPath(body.path)
        : normalizeDocumentPath(`${slugify(text(body.title) ?? "document")}.md`);
    } catch (error) {
      return res.status(400).json({ error: errorMessage(error) });
    }
    const title = text(body.title) ?? path;
    const kind = parseDocumentKind(body.kind) ?? "markdown";
    try {
      res.status(201).json(createDocument(db, inceptionId, {
        path,
        title,
        kind,
        body: typeof body.body === "string" ? body.body : "",
      }));
    } catch (error) {
      res.status(409).json({ error: errorMessage(error) });
    }
  });

  app.patch("/api/documents/:id", (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (body.title !== undefined && !text(body.title)) {
      return res.status(400).json({ error: "title cannot be empty" });
    }
    if (body.kind !== undefined && !parseDocumentKind(body.kind)) {
      return res.status(400).json({ error: "kind must be markdown, text, or link" });
    }
    let path: string | undefined;
    if (body.path !== undefined) {
      try {
        path = normalizeDocumentPath(String(body.path));
      } catch (error) {
        return res.status(400).json({ error: errorMessage(error) });
      }
    }
    try {
      const document = updateDocument(db, numberId(req.params.id), {
        title: text(body.title),
        kind: parseDocumentKind(body.kind),
        body: typeof body.body === "string" ? body.body : undefined,
        path,
      });
      if (!document) return res.status(404).json({ error: "Document not found" });
      res.json(document);
    } catch (error) {
      res.status(409).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/documents/:id", (req, res) => {
    if (!deleteDocument(db, numberId(req.params.id))) {
      return res.status(404).json({ error: "Document not found" });
    }
    res.status(204).end();
  });

  app.post("/api/inceptions/:id/author/sessions", (req, res) => {
    const inceptionId = numberId(req.params.id);
    const prompt = text((req.body as Record<string, unknown>).prompt);
    if (!prompt) return res.status(400).json({ error: "prompt is required" });
    try {
      const { id, promise } = authorService.startSession(inceptionId, prompt);
      promise.catch(() => undefined);
      res.status(202).json({ id, status: "active", turnStatus: "awaiting_model" });
    } catch (error) {
      res.status(404).json({ error: errorMessage(error) });
    }
  });

  app.get("/api/author/sessions/:sessionId", (req, res) => {
    const session = authorService.getSession(String(req.params.sessionId));
    if (!session) return res.status(404).json({ error: "Author session not found" });
    res.json(session);
  });

  app.get("/api/author/sessions/:sessionId/events", (req, res) => {
    const sessionId = String(req.params.sessionId);
    const session = authorService.getSession(sessionId);
    if (!session) return res.status(404).json({ error: "Author session not found" });
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    for (const event of session.events) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
    if (req.query.live !== "1" || session.status !== "active") {
      res.end();
      return;
    }
    const stream = authorService.eventStreamFor(sessionId);
    if (!stream) {
      res.end();
      return;
    }
    const unsubscribe = stream.subscribe((event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === "applied" || event.type === "error") {
        unsubscribe();
        res.end();
      }
    });
    req.on("close", unsubscribe);
  });

  app.post("/api/author/sessions/:sessionId/messages", async (req, res) => {
    const content = text((req.body as Record<string, unknown>).content);
    if (!content) return res.status(400).json({ error: "content is required" });
    try {
      const session = await authorService.sendMessage(String(req.params.sessionId), content);
      res.json(session);
    } catch (error) {
      res.status(409).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/author/sessions/:sessionId/apply", (req, res) => {
    try {
      const session = authorService.applySession(String(req.params.sessionId));
      res.json(session);
    } catch (error) {
      res.status(409).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/author/sessions/:sessionId/discard", (req, res) => {
    try {
      const session = authorService.discardSession(String(req.params.sessionId));
      res.json(session);
    } catch (error) {
      res.status(404).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/inceptions/:id/artifacts", (req, res) => {
    const inceptionId = numberId(req.params.id);
    if (!getInception(db, inceptionId)) return res.status(404).json({ error: "Inception not found" });
    const body = req.body as Record<string, unknown>;
    const filename = sanitizeFilename(text(body.filename));
    if (!filename) return res.status(400).json({ error: "filename is required" });
    const contentBase64 = typeof body.contentBase64 === "string" ? body.contentBase64 : "";
    if (!contentBase64) return res.status(400).json({ error: "contentBase64 is required" });
    let bytes: Buffer;
    try {
      bytes = Buffer.from(contentBase64, "base64");
    } catch {
      return res.status(400).json({ error: "contentBase64 is invalid" });
    }
    if (!bytes.length) return res.status(400).json({ error: "artifact content is empty" });
    if (bytes.length > MAX_ARTIFACT_BYTES) {
      return res.status(400).json({ error: "artifact exceeds the 5MB limit" });
    }

    const storedName = `${inceptionId}-${Date.now()}-${randomBytes(4).toString("hex")}${extname(filename)}`;
    const artifactDir = join(dataDir, "artifacts");
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(join(artifactDir, storedName), bytes);
    res.status(201).json(createArtifact(db, inceptionId, {
      filename,
      mediaType: text(body.mediaType) ?? "application/octet-stream",
      byteSize: bytes.length,
      note: text(body.note) ?? "",
      storedName,
    }));
  });

  app.delete("/api/artifacts/:id", (req, res) => {
    const artifact = deleteArtifact(db, numberId(req.params.id));
    if (!artifact) return res.status(404).json({ error: "Artifact not found" });
    try {
      unlinkSync(join(dataDir, "artifacts", artifact.storedName));
    } catch {
      /* best-effort cleanup */
    }
    res.status(204).end();
  });

  app.post("/api/inceptions/:id/primer/health", async (req, res) => {
    const inception = getInception(db, numberId(req.params.id));
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    const primerUrl = text((req.body as Record<string, unknown>).primerUrl) ?? inception.primerUrl;
    if (!primerUrl) return res.status(400).json({ error: "primerUrl is required" });
    try {
      res.json(await checkPrimerHealth(fetchFn, primerUrl));
    } catch (error) {
      res.status(502).json({ error: errorMessage(error) });
    }
  });

  app.get("/api/inceptions/:id/primer/accounts", async (req, res) => {
    const inception = getInception(db, numberId(req.params.id));
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    if (!inception.primerUrl) return res.status(400).json({ error: "Set a Primer URL first" });
    try {
      res.json(await listPrimerAccounts(fetchFn, inception.primerUrl));
    } catch (error) {
      res.status(502).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/inceptions/:id/primer/ask", async (req, res) => {
    const inceptionId = numberId(req.params.id);
    const inception = getInception(db, inceptionId);
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    const body = req.body as Record<string, unknown>;
    const question = text(body.question);
    if (!question) return res.status(400).json({ error: "question is required" });
    const primerUrl = text(body.primerUrl) ?? inception.primerUrl;
    const userId = text(body.userId) ?? inception.primerUserId;
    const projectId = text(body.projectId) ?? inception.primerProjectId;
    if (!primerUrl) return res.status(400).json({ error: "primerUrl is required" });
    if (!userId) return res.status(400).json({ error: "primer userId is required" });

    try {
      const result = await askPrimer(fetchFn, {
        primerUrl,
        userId,
        question,
        projectId: projectId || undefined,
      });
      const note = createPrimerNote(db, inceptionId, {
        question: result.question,
        answer: result.answer,
        projectId: result.projectId,
        evidenceJson: result.evidenceJson,
      });
      res.status(201).json(note);
    } catch (error) {
      const status = error instanceof PrimerClientError ? 502 : 500;
      res.status(status).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/primer-notes/:id", (req, res) => {
    if (!deletePrimerNote(db, numberId(req.params.id))) {
      return res.status(404).json({ error: "Primer note not found" });
    }
    res.status(204).end();
  });

  app.post("/api/inceptions/:id/accept", (req, res) => {
    const id = numberId(req.params.id);
    const inception = getInception(db, id);
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    if (!inception.brief.trim() && listDocuments(db, id).length === 0) {
      return res.status(409).json({ error: "Add a brief or at least one document before accepting" });
    }
    res.json(updateInception(db, id, { status: "accepted" }));
  });

  app.post("/api/inceptions/:id/export", (req, res) => {
    const id = numberId(req.params.id);
    const inception = getInception(db, id);
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    try {
      if (inception.status === "drafting") {
        updateInception(db, id, { status: "accepted" });
      }
      const current = getInception(db, id)!;
      const result = exportBootstrap(db, current, dataDir);
      res.status(201).json({
        export: result.exportRecord,
        manifest: result.manifest,
        inception: getInception(db, id),
      });
    } catch (error) {
      res.status(409).json({ error: errorMessage(error) });
    }
  });

  app.get("/api/inceptions/:id/exports", (req, res) => {
    const id = numberId(req.params.id);
    if (!getInception(db, id)) return res.status(404).json({ error: "Inception not found" });
    res.json(listExports(db, id));
  });

  app.get("*path", (_req, res) => res.sendFile(reactIndex));
  return app;
}

export function startServer({
  db,
  port,
  host,
  dataDir,
}: {
  db: Database.Database;
  port: number;
  host: string;
  dataDir?: string;
}): Server {
  return createApp({ db, dataDir }).listen(port, host, () => {
    console.log(`Prelude running at http://${host}:${port}`);
  });
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberId(value: string | string[] | undefined): number {
  return Number(Array.isArray(value) ? value[0] : value);
}

function parseDocumentKind(value: unknown): DocumentKind | undefined {
  return typeof value === "string" && documentKinds.has(value as DocumentKind)
    ? value as DocumentKind
    : undefined;
}

function parseStatus(value: unknown): InceptionStatus | undefined {
  return typeof value === "string" && inceptionStatuses.has(value as InceptionStatus)
    ? value as InceptionStatus
    : undefined;
}

function sanitizeFilename(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const base = value.replace(/[/\\]/g, "").trim();
  return base || undefined;
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "document";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
