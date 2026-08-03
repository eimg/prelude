import express, { type Express } from "express";
import type { Server } from "node:http";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { AuthorService, createDefaultAuthor, resolveAuthorMode, type Author } from "./author/index.js";
import { exportBootstrap } from "./bootstrap.js";
import { resolveDataDir } from "./db.js";
import {
  askPrimer,
  listPrimerAccounts,
  normalizePrimerUrl,
  PrimerClientError,
  probePrimerStatus,
  type FetchFn,
} from "./primer.js";
import { RECOMMENDED_DOCUMENTS, normalizeDocumentPath } from "./recommendations.js";
import {
  createArtifact,
  createDiscussionReply,
  createDiscussionTopic,
  createDocument,
  createInception,
  createPrimerNote,
  clearExportAdoption,
  deleteArtifact,
  deleteDiscussionReply,
  deleteDiscussionTopic,
  deleteDocument,
  deleteInception,
  deletePrimerNote,
  getDiscussionTopic,
  getExport,
  getInception,
  listArtifacts,
  listDiscussionTopicDetails,
  listDocuments,
  listExportCatalog,
  listExports,
  listInceptions,
  listPrimerNotes,
  markExportAdopted,
  updateDiscussionReply,
  updateDiscussionTopic,
  updateDocument,
  updateInception,
} from "./store.js";
import {
  listExportFiles,
  resolveExportFile,
  streamExportPackage,
} from "./exportServe.js";
import { DEFAULT_PRIMER_URL, type DocumentKind, type InceptionStatus } from "./types.js";
import { attachHmr, webAssets, webFromSource, webIndex } from "./webAssets.js";
import {
  authenticateRequests,
  authorizePreludeRequest,
  createAuthAdapterFromEnv,
  sameOriginWrites,
  sessionRoutes,
  type PreludeAuthAdapter,
} from "./auth.js";
import {
  createSteeringNotifier,
  clearSteeringUrl,
  ensureSteeringDecisionStore,
  listSteeringDecisions,
  parseSteeringActionRequest,
  parseSteeringDecisionNotice,
  probeSteeringIntegration,
  recordSteeringDecision,
  resolveSteeringConfig,
  setSteeringUrl,
  steeringEnvironmentFromProcess,
  type SteeringEnvironmentConfig,
  type SteeringActionReceipt,
  type SteeringNotification,
} from "./steering.js";

const documentKinds = new Set<DocumentKind>(["markdown", "text", "link"]);
const inceptionStatuses = new Set<InceptionStatus>(["drafting", "accepted", "exported"]);
const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;

export function createApp({
  db,
  fetchFn = fetch,
  authAdapter = createAuthAdapterFromEnv(),
  dataDir = resolveDataDir(),
  createAuthor = () => createDefaultAuthor(fetchFn),
  steeringEnvironment = steeringEnvironmentFromProcess(),
}: {
  db: Database.Database;
  fetchFn?: FetchFn;
  authAdapter?: PreludeAuthAdapter;
  dataDir?: string;
  createAuthor?: () => Author;
  steeringEnvironment?: SteeringEnvironmentConfig;
}): Express {
  const app = express();
  ensureSteeringDecisionStore(db);
  const authorService = new AuthorService(db, createAuthor);
  const notifySteering = createSteeringNotifier(fetchFn, () => resolveSteeringConfig(db, steeringEnvironment));
  app.use("/api", (_req, res, next) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    next();
  });
  app.use(express.json({ limit: "6mb" }));
  app.use("/api", sameOriginWrites());
  app.use(webAssets());

  app.get("/api/health", (_req, res) => res.json({ ok: true, service: "prelude" }));
  sessionRoutes(app, authAdapter);

  app.use("/api", authenticateRequests(authAdapter), authorizePreludeRequest);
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

  app.get("/api/integrations/steering", async (_req, res) => {
    res.json(await probeSteeringIntegration(db, fetchFn, steeringEnvironment));
  });

  app.patch("/api/integrations/steering", async (req, res) => {
    if (req.body?.url !== null && typeof req.body?.url !== "string") {
      return res.status(400).json({ error: "url must be a string or null" });
    }
    try {
      if (req.body.url === null) clearSteeringUrl(db);
      else setSteeringUrl(db, req.body.url);
      return res.json(await probeSteeringIntegration(db, fetchFn, steeringEnvironment));
    } catch (error) {
      return res.status(400).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/integrations/steering/test", async (_req, res) => {
    res.json(await probeSteeringIntegration(db, fetchFn, steeringEnvironment));
  });

  app.post("/api/steering/actions", (req, res) => {
    const action = parseSteeringActionRequest(req.body);
    if (!action) return res.status(400).json({ error: "Invalid acme.steering.action.v1 payload" });
    if (action.actionKey !== "prelude.package_accepted_export" || action.resource.type !== "inception") {
      return res.status(400).json(actionReceipt(action.requestId, "rejected", action.resource.expectedRevision, "Unsupported Prelude steering action."));
    }
    const inception = getInception(db, numberId(action.resource.id));
    if (!inception) return res.status(404).json(actionReceipt(action.requestId, "rejected", action.resource.expectedRevision, "Inception not found."));
    if (inception.status === "exported") {
      return res.json(actionReceipt(action.requestId, "already_applied", String(inception.updatedAt), "The inception is already exported."));
    }
    if (String(inception.updatedAt) !== action.resource.expectedRevision) {
      return res.status(409).json(actionReceipt(action.requestId, "stale", String(inception.updatedAt), "The inception changed before the action was applied."));
    }
    if (inception.status !== "accepted") {
      return res.status(409).json(actionReceipt(action.requestId, "rejected", String(inception.updatedAt), "Only an accepted inception can be exported."));
    }
    try {
      exportBootstrap(db, inception, dataDir);
      const exported = getInception(db, inception.id)!;
      const eventId = `prelude:inception:${exported.id}:inception.exported:${exported.updatedAt}`;
      notifySteering(inceptionNotification(exported, "inception.exported", "Bootstrap package exported", "resolved"));
      return res.json({ ...actionReceipt(action.requestId, "applied", String(exported.updatedAt), "Prelude exported the accepted bootstrap package."), eventId });
    } catch (error) {
      return res.status(409).json(actionReceipt(action.requestId, "rejected", String(inception.updatedAt), errorMessage(error)));
    }
  });

  app.post("/api/steering/decisions", (req, res) => {
    const notice = parseSteeringDecisionNotice(req.body);
    if (!notice) return res.status(400).json({ error: "Invalid acme.steering.decision.v1 payload" });
    if (notice.actionKey !== "prelude.package_accepted_export" || notice.resource.type !== "inception") {
      return res.status(400).json({ error: "Unsupported Prelude Steering decision" });
    }
    const inception = getInception(db, numberId(notice.resource.id));
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    const receipt = recordSteeringDecision(db, notice, String(inception.updatedAt));
    return res.status(receipt.status === "recorded" ? 202 : receipt.status === "already_recorded" ? 200 : 409).json(receipt);
  });

  app.get("/api/steering/decisions", (req, res) => {
    const resourceType = text(req.query.resourceType);
    const resourceId = text(req.query.resourceId);
    if (!resourceType || !resourceId) return res.status(400).json({ error: "resourceType and resourceId are required" });
    return res.json({ items: listSteeringDecisions(db, resourceType, resourceId) });
  });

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
    const inception = createInception(db, {
      name,
      brief: text(body.brief) ?? text(body.prompt) ?? "",
      targetWorkspacePath: text(body.targetWorkspacePath) ?? "",
      primerUrl: text(body.primerUrl) ?? DEFAULT_PRIMER_URL,
      primerUserId: text(body.primerUserId) ?? "",
      primerProjectId: text(body.primerProjectId) ?? "",
    });
    notifySteering(inceptionNotification(inception, "inception.created", "Inception created"));
    res.status(201).json(inception);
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
      discussions: listDiscussionTopicDetails(db, id),
      steeringDecisions: listSteeringDecisions(db, "inception", String(id)),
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
    if (body.status !== undefined) {
      notifySteering(inceptionNotification(
        inception,
        `inception.${inception.status}`,
        `Inception marked ${inception.status}`,
        inception.status === "accepted" ? "open" : inception.status === "exported" ? "resolved" : "superseded",
      ));
    }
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
    res.json(await probePrimerStatus(fetchFn, primerUrl));
  });

  app.get("/api/inceptions/:id/primer/accounts", async (req, res) => {
    const inception = getInception(db, numberId(req.params.id));
    if (!inception) return res.status(404).json({ error: "Inception not found" });
    if (!inception.primerUrl) return res.status(400).json({ error: "Set a Primer URL first" });
    try {
      res.json(await listPrimerAccounts(fetchFn, inception.primerUrl, {
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      }));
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

    try {
      const result = await askPrimer(fetchFn, {
        primerUrl,
        userId,
        question,
        projectId: projectId || undefined,
        credential: {
          authorization: req.headers.authorization,
          cookie: req.headers.cookie,
        },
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

  app.post("/api/inceptions/:id/discussions", (req, res) => {
    const inceptionId = numberId(req.params.id);
    if (!getInception(db, inceptionId)) return res.status(404).json({ error: "Inception not found" });
    const body = req.body as Record<string, unknown>;
    const title = text(body.title);
    if (!title) return res.status(400).json({ error: "title is required" });
    try {
      const topic = createDiscussionTopic(db, inceptionId, {
        title,
        body: typeof body.body === "string" ? body.body : "",
        authorName: typeof body.authorName === "string" ? body.authorName : "",
        includeInContext: Boolean(body.includeInContext),
      });
      res.status(201).json({ ...topic, replies: [] });
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });

  app.patch("/api/discussions/:id", (req, res) => {
    const id = numberId(req.params.id);
    const body = req.body as Record<string, unknown>;
    try {
      const topic = updateDiscussionTopic(db, id, {
        title: typeof body.title === "string" ? body.title : undefined,
        body: typeof body.body === "string" ? body.body : undefined,
        authorName: typeof body.authorName === "string" ? body.authorName : undefined,
        includeInContext: typeof body.includeInContext === "boolean"
          ? body.includeInContext
          : undefined,
      });
      if (!topic) return res.status(404).json({ error: "Discussion topic not found" });
      res.json(topic);
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/discussions/:id", (req, res) => {
    if (!deleteDiscussionTopic(db, numberId(req.params.id))) {
      return res.status(404).json({ error: "Discussion topic not found" });
    }
    res.status(204).end();
  });

  app.post("/api/discussions/:id/replies", (req, res) => {
    const topicId = numberId(req.params.id);
    if (!getDiscussionTopic(db, topicId)) {
      return res.status(404).json({ error: "Discussion topic not found" });
    }
    const body = req.body as Record<string, unknown>;
    const replyBody = typeof body.body === "string" ? body.body.trim() : "";
    if (!replyBody) return res.status(400).json({ error: "body is required" });
    try {
      const reply = createDiscussionReply(db, topicId, {
        body: replyBody,
        authorName: typeof body.authorName === "string" ? body.authorName : "",
      });
      res.status(201).json(reply);
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });

  app.patch("/api/discussion-replies/:id", (req, res) => {
    const id = numberId(req.params.id);
    const body = req.body as Record<string, unknown>;
    try {
      const reply = updateDiscussionReply(db, id, {
        body: typeof body.body === "string" ? body.body : undefined,
        authorName: typeof body.authorName === "string" ? body.authorName : undefined,
      });
      if (!reply) return res.status(404).json({ error: "Discussion reply not found" });
      res.json(reply);
    } catch (error) {
      res.status(400).json({ error: errorMessage(error) });
    }
  });

  app.delete("/api/discussion-replies/:id", (req, res) => {
    if (!deleteDiscussionReply(db, numberId(req.params.id))) {
      return res.status(404).json({ error: "Discussion reply not found" });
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
    const accepted = updateInception(db, id, { status: "accepted" })!;
    notifySteering(inceptionNotification(accepted, "inception.accepted", "Inception accepted and ready to export", "open"));
    res.json(accepted);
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
      const exported = getInception(db, id)!;
      notifySteering(inceptionNotification(exported, "inception.exported", "Bootstrap package exported", "resolved"));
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

  // Bootstrap export catalog / fetch / adoption (soft handoff for Helix and others).
  app.get("/api/exports", (req, res) => {
    const raw = typeof req.query.status === "string" ? req.query.status : "all";
    const status =
      raw === "available" || raw === "new" || raw === "adopted" || raw === "all" ? raw : "all";
    res.json(listExportCatalog(db, status));
  });

  app.get("/api/exports/:exportId", (req, res) => {
    const exportRecord = getExport(db, numberId(req.params.exportId));
    if (!exportRecord) return res.status(404).json({ error: "Export not found" });
    const inception = getInception(db, exportRecord.inceptionId);
    res.json({
      ...exportRecord,
      inceptionName: inception?.name ?? "",
      summary: (inception?.brief ?? "").trim(),
    });
  });

  app.get("/api/exports/:exportId/manifest", (req, res) => {
    const exportRecord = getExport(db, numberId(req.params.exportId));
    if (!exportRecord) return res.status(404).json({ error: "Export not found" });
    const file = resolveExportFile(exportRecord.exportPath, "bootstrap.json");
    if (!file) return res.status(404).json({ error: "Manifest not found on disk" });
    res.type("application/json").sendFile(file);
  });

  app.get("/api/exports/:exportId/files", (req, res) => {
    const exportRecord = getExport(db, numberId(req.params.exportId));
    if (!exportRecord) return res.status(404).json({ error: "Export not found" });
    res.json({ files: listExportFiles(exportRecord.exportPath) });
  });

  app.get("/api/exports/:exportId/file", (req, res) => {
    const exportRecord = getExport(db, numberId(req.params.exportId));
    if (!exportRecord) return res.status(404).json({ error: "Export not found" });
    const relativePath = typeof req.query.path === "string" ? req.query.path : "";
    const file = resolveExportFile(exportRecord.exportPath, relativePath);
    if (!file) return res.status(404).json({ error: "File not found" });
    res.sendFile(file);
  });

  app.get("/api/exports/:exportId/files/*filePath", (req, res) => {
    const exportRecord = getExport(db, numberId(req.params.exportId));
    if (!exportRecord) return res.status(404).json({ error: "Export not found" });
    const raw = req.params.filePath;
    const relativePath = Array.isArray(raw) ? raw.join("/") : String(raw ?? "");
    const file = resolveExportFile(exportRecord.exportPath, relativePath);
    if (!file) return res.status(404).json({ error: "File not found" });
    res.sendFile(file);
  });

  app.get("/api/exports/:exportId/package", async (req, res) => {
    const exportRecord = getExport(db, numberId(req.params.exportId));
    if (!exportRecord) return res.status(404).json({ error: "Export not found" });
    try {
      await streamExportPackage(res, exportRecord.exportPath);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({ error: errorMessage(error) });
      } else {
        res.end();
      }
    }
  });

  app.post("/api/exports/:exportId/adopt", (req, res) => {
    const body = (req.body ?? {}) as { adoptedBy?: unknown; adoptionNote?: unknown };
    const updated = markExportAdopted(db, numberId(req.params.exportId), {
      adoptedBy: typeof body.adoptedBy === "string" ? body.adoptedBy : undefined,
      adoptionNote: typeof body.adoptionNote === "string" ? body.adoptionNote : undefined,
    });
    if (!updated) return res.status(404).json({ error: "Export not found" });
    notifySteering(exportNotification(updated, "export.adopted", "Bootstrap export adopted"));
    res.json(updated);
  });

  app.post("/api/exports/:exportId/clear-adoption", (req, res) => {
    const updated = clearExportAdoption(db, numberId(req.params.exportId));
    if (!updated) return res.status(404).json({ error: "Export not found" });
    notifySteering(exportNotification(updated, "export.adoption_cleared", "Bootstrap export returned to the catalog"));
    res.json(updated);
  });

  app.get("*path", webIndex());
  return app;
}

function inceptionNotification(
  inception: import("./types.js").Inception,
  type: string,
  summary: string,
  state?: "open" | "resolved" | "withdrawn" | "superseded",
): SteeringNotification {
  return {
    schemaVersion: "acme.steering.notification.v1",
    id: `prelude:inception:${inception.id}:${type}:${inception.updatedAt}`,
    source: { product: "prelude", resourceType: "inception", resourceId: String(inception.id), revision: String(inception.updatedAt) },
    event: { type, occurredAt: new Date(inception.updatedAt).toISOString(), summary, detail: inception.name },
    ...(state ? { steering: {
      caseKey: `inception:${inception.id}:export`, state,
      title: `Export ${inception.name}`,
      action: "prelude.package_accepted_export",
      reason: "An accepted inception can be packaged for Helix pickup.",
      proposedAction: "Export the current accepted inception as a versioned bootstrap package.",
      recommendation: "Export after confirming the accepted material is the intended handoff.",
      reversible: true, facts: { accepted: inception.status === "accepted" },
    } } : {}),
  };
}

function exportNotification(
  exported: import("./types.js").BootstrapExport,
  type: string,
  summary: string,
): SteeringNotification {
  const occurredAt = exported.adoptedAt ?? Date.now();
  return {
    schemaVersion: "acme.steering.notification.v1",
    id: `prelude:export:${exported.id}:${type}:${occurredAt}`,
    source: { product: "prelude", resourceType: "export", resourceId: String(exported.id), revision: String(occurredAt) },
    event: { type, occurredAt: new Date(occurredAt).toISOString(), summary, detail: `Export v${exported.version}` },
  };
}

function actionReceipt(
  requestId: string,
  status: SteeringActionReceipt["status"],
  sourceRevision: string,
  summary: string,
): SteeringActionReceipt {
  return { schemaVersion: "acme.steering.action-receipt.v1", requestId, status, sourceRevision, summary };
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
  const server = createApp({ db, dataDir }).listen(port, host, () => {
    console.log(
      `Prelude running at http://${host}:${port}${webFromSource() ? "  (web from source)" : ""}`,
    );
  });
  attachHmr(server);
  return server;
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
