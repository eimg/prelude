import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { FakeAuthor } from "../src/author/index.js";
import { openDatabase } from "../src/db.js";
import { createApp } from "../src/app.js";
import { BOOTSTRAP_SCHEMA_VERSION } from "../src/types.js";

describe("prelude API", () => {
  let dataDir: string;
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof createApp>;
  let primerCalls: string[];

  before(() => {
    dataDir = mkdtempSync(join(tmpdir(), "prelude-"));
    db = openDatabase(dataDir);
    primerCalls = [];
    app = createApp({
      db,
      dataDir,
      createAuthor: () => new FakeAuthor(),
      fetchFn: async (input, init) => {
        const url = new URL(String(input));
        primerCalls.push(`${init?.method ?? "GET"} ${url.pathname}`);
        if (url.pathname === "/api/health") {
          if (url.host === "primer.test") return Response.json({ ok: true });
          if (url.host === "steering.test") return Response.json({ ok: true, product: "acme-steering" });
          return Response.json({ ok: false }, { status: 503 });
        }
        if (url.pathname === "/api/accounts") {
          return Response.json({
            users: [{ id: "u-maya" }],
            projects: [{ id: "clientcore" }],
          });
        }
        if (url.pathname === "/api/notifications/check") {
          return Response.json({ ok: true, product: "prelude" });
        }
        if (url.pathname === "/api/session" && init?.method === "POST") {
          return new Response(JSON.stringify({ session: {}, user: { id: "u-maya" } }), {
            status: 201,
            headers: {
              "content-type": "application/json",
              "set-cookie": "primer_session=test; Path=/",
            },
          });
        }
        if (url.pathname === "/api/session" && init?.method === "DELETE") {
          return Response.json({ signedOut: true });
        }
        if (url.pathname === "/api/chat" && init?.method === "POST") {
          const payload = JSON.parse(String(init.body)) as { question: string };
          return new Response([
            JSON.stringify({ type: "status", stage: "generation" }),
            JSON.stringify({
              type: "result",
              answer: {
                answer: `Grounded reply for: ${payload.question}`,
                evidence: [{ id: "e1" }],
              },
            }),
          ].join("\n"), {
            status: 200,
            headers: { "content-type": "application/x-ndjson" },
          });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      },
    });
  });

  after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("starts empty and reports health plus recommendations", async () => {
    await request(app).get("/api/health").expect(200, { ok: true, service: "prelude" });
    const status = await request(app).get("/api/status").expect(200);
    assert.equal(status.body.service, "prelude");
    assert.ok(String(status.body.dataDir).includes("prelude-") || String(status.body.exportsDir).endsWith("exports"));
    await request(app).get("/api/inceptions").expect(200, []);
    const recommendations = await request(app).get("/api/recommendations").expect(200);
    assert.ok(recommendations.body.some((item: { path: string }) => item.path === "intent.md"));
  });

  it("manages and tests the optional Steering connection without storing credentials", async () => {
    const saved = await request(app)
      .patch("/api/integrations/steering")
      .send({ url: "http://steering.test/" })
      .expect(200);
    assert.equal(saved.body.url, "http://steering.test");
    assert.equal(saved.body.source, "stored");
    assert.equal(saved.body.status, "online");

    const tested = await request(app).post("/api/integrations/steering/test").expect(200);
    assert.equal(tested.body.status, "online");
    assert.equal(Object.hasOwn(tested.body, "token"), false);

    const disabled = await request(app)
      .patch("/api/integrations/steering")
      .send({ url: "" })
      .expect(200);
    assert.equal(disabled.body.configured, false);
    assert.equal(disabled.body.source, "stored");

    const reset = await request(app)
      .patch("/api/integrations/steering")
      .send({ url: null })
      .expect(200);
    assert.equal(reset.body.source, "unconfigured");
  });

  it("authors freeform documents, applies drafts, and exports bootstrap artifacts", async () => {
    const created = await request(app)
      .post("/api/inceptions")
      .send({
        name: "Harbor Desk",
        brief: "Local dispatch console for marina staff.",
        primerUrl: "http://primer.test",
        primerUserId: "u-maya",
        primerProjectId: "clientcore",
      })
      .expect(201);
    const id = created.body.id as number;

    const primerOnline = await request(app)
      .post(`/api/inceptions/${id}/primer/health`)
      .send({ primerUrl: "http://primer.test" })
      .expect(200);
    assert.equal(primerOnline.body.status, "online");

    const primerOffline = await request(app)
      .post(`/api/inceptions/${id}/primer/health`)
      .send({ primerUrl: "http://primer-down.test" })
      .expect(200);
    assert.equal(primerOffline.body.status, "offline");

    const started = await request(app)
      .post(`/api/inceptions/${id}/author/sessions`)
      .send({ prompt: "Draft architecture for the marina console" })
      .expect(202);

    let session = await waitForAuthor(started.body.id as string);
    assert.equal(session.status, "active");
    assert.ok(session.drafts.length >= 1);
    assert.equal(session.drafts[0]?.path, "architecture.md");

    session = (await request(app)
      .post(`/api/author/sessions/${session.id}/apply`)
      .expect(200)).body;
    assert.equal(session.status, "applied");

    const detail = await request(app).get(`/api/inceptions/${id}`).expect(200);
    assert.ok(detail.body.documents.some((doc: { path: string }) => doc.path === "architecture.md"));

    await request(app)
      .post(`/api/inceptions/${id}/documents`)
      .send({ path: "ops/notes.md", title: "Ops notes", body: "Keep it local." })
      .expect(201);

    await request(app)
      .post(`/api/inceptions/${id}/artifacts`)
      .send({
        filename: "wireframe.txt",
        mediaType: "text/plain",
        contentBase64: Buffer.from("dock map").toString("base64"),
      })
      .expect(201);

    const note = await request(app)
      .post(`/api/inceptions/${id}/primer/ask`)
      .send({ question: "How do marinas track slip handoffs?" })
      .expect(201);
    assert.match(note.body.answer, /Grounded reply/);
    assert.ok(primerCalls.includes("POST /api/chat"));

    const exported = await request(app).post(`/api/inceptions/${id}/export`).expect(201);
    assert.equal(exported.body.manifest.schemaVersion, BOOTSTRAP_SCHEMA_VERSION);
    assert.equal(exported.body.manifest.brief, "Local dispatch console for marina staff.");
    assert.ok(exported.body.manifest.documents.some((doc: { path: string }) => doc.path === "ops/notes.md"));
    assert.deepEqual(exported.body.manifest.discussions, []);
    assert.equal(exported.body.manifest.targetWorkspacePath, undefined);
    assert.ok(String(exported.body.manifest.exportPath).includes(join("exports", String(id))));

    const index = readFileSync(join(exported.body.export.exportPath, "INDEX.md"), "utf8");
    assert.match(index, /Harbor Desk/);
    const nested = readFileSync(join(exported.body.export.exportPath, "documents", "ops", "notes.md"), "utf8");
    assert.match(nested, /Keep it local/);

    assert.equal(exported.body.export.adoptionStatus, "available");
    const catalog = await request(app).get("/api/exports?status=available").expect(200);
    const catalogItem = catalog.body.find((item: { id: number }) => item.id === exported.body.export.id);
    assert.ok(catalogItem);
    assert.equal(catalogItem.inceptionName, "Harbor Desk");
    assert.match(String(catalogItem.summary), /marina/i);

    const byNew = await request(app).get("/api/exports?status=new").expect(200);
    assert.ok(byNew.body.some((item: { id: number }) => item.id === exported.body.export.id));

    const manifest = await request(app).get(`/api/exports/${exported.body.export.id}/manifest`).expect(200);
    assert.equal(manifest.body.schemaVersion, BOOTSTRAP_SCHEMA_VERSION);

    const files = await request(app).get(`/api/exports/${exported.body.export.id}/files`).expect(200);
    assert.ok(files.body.files.includes("bootstrap.json"));
    assert.ok(files.body.files.includes("documents/ops/notes.md"));

    await request(app)
      .get(`/api/exports/${exported.body.export.id}/files/documents/ops/notes.md`)
      .expect(200);

    await request(app)
      .get(`/api/exports/${exported.body.export.id}/file`)
      .query({ path: "../bootstrap.json" })
      .expect(404);

    const pack = await request(app)
      .get(`/api/exports/${exported.body.export.id}/package`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200);
    assert.ok(Buffer.isBuffer(pack.body) && pack.body.length > 20);

    const adopted = await request(app)
      .post(`/api/exports/${exported.body.export.id}/adopt`)
      .send({ adoptedBy: "helix-test", adoptionNote: "workspace /tmp/demo" })
      .expect(200);
    assert.equal(adopted.body.adoptionStatus, "adopted");
    assert.equal(adopted.body.adoptedBy, "helix-test");

    const availableAfter = await request(app).get("/api/exports?status=available").expect(200);
    assert.ok(!availableAfter.body.some((item: { id: number }) => item.id === exported.body.export.id));

    const cleared = await request(app)
      .post(`/api/exports/${exported.body.export.id}/clear-adoption`)
      .expect(200);
    assert.equal(cleared.body.adoptionStatus, "available");
  });

  it("refuses export without brief or documents", async () => {
    const created = await request(app)
      .post("/api/inceptions")
      .send({ name: "Empty" })
      .expect(201);
    await request(app).post(`/api/inceptions/${created.body.id}/export`).expect(409);
  });

  it("opens discussion topics, replies, and exports only in-context topics", async () => {
    const created = await request(app)
      .post("/api/inceptions")
      .send({ name: "Talk Desk", brief: "Discuss before drafting." })
      .expect(201);
    const id = created.body.id as number;

    const topic = await request(app)
      .post(`/api/inceptions/${id}/discussions`)
      .send({
        title: "Slip naming",
        body: "Should slips use berth codes?",
        authorName: "Maya",
        includeInContext: false,
      })
      .expect(201);
    assert.equal(topic.body.title, "Slip naming");
    assert.equal(topic.body.includeInContext, false);
    assert.equal(topic.body.authorName, "Maya");

    const firstReply = await request(app)
      .post(`/api/discussions/${topic.body.id}/replies`)
      .send({ body: "Parking this for later.", authorName: "Jon" })
      .expect(201);
    assert.equal(firstReply.body.authorName, "Jon");

    await request(app)
      .post(`/api/discussions/${topic.body.id}/replies`)
      .send({
        body: "Yes — reuse berth codes from Primer.",
        authorName: "Sam",
      })
      .expect(201);

    const privateExport = await request(app).post(`/api/inceptions/${id}/export`).expect(201);
    assert.deepEqual(privateExport.body.manifest.discussions, []);

    await request(app)
      .patch(`/api/discussions/${topic.body.id}`)
      .send({ includeInContext: true })
      .expect(200);

    const detail = await request(app).get(`/api/inceptions/${id}`).expect(200);
    assert.equal(detail.body.discussions.length, 1);
    assert.equal(detail.body.discussions[0].replies.length, 2);
    assert.equal(detail.body.discussions[0].includeInContext, true);

    const exported = await request(app).post(`/api/inceptions/${id}/export`).expect(201);
    assert.equal(exported.body.manifest.discussions.length, 1);
    assert.equal(exported.body.manifest.discussions[0].title, "Slip naming");
    assert.match(exported.body.manifest.discussions[0].body, /berth codes/);
    assert.equal(exported.body.manifest.discussions[0].replies.length, 2);
    assert.match(exported.body.manifest.discussions[0].replies[1].body, /reuse berth codes/);

    const topicFile = readFileSync(
      join(exported.body.export.exportPath, "discussions", `topic-${topic.body.id}.json`),
      "utf8",
    );
    assert.match(topicFile, /Slip naming/);

    await request(app).delete(`/api/discussion-replies/${firstReply.body.id}`).expect(204);
    await request(app).delete(`/api/discussions/${topic.body.id}`).expect(204);
    const after = await request(app).get(`/api/inceptions/${id}`).expect(200);
    assert.equal(after.body.discussions.length, 0);
  });

  async function waitForAuthor(sessionId: string): Promise<AuthorSessionLike> {
    for (let attempt = 0; attempt < 40; attempt++) {
      const response = await request(app).get(`/api/author/sessions/${sessionId}`).expect(200);
      const session = response.body as AuthorSessionLike;
      if (session.events.some((event) => event.type === "assistant_replied" || event.type === "error")) {
        return session;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("author session did not complete");
  }
});

type AuthorSessionLike = {
  id: string;
  status: string;
  drafts: Array<{ path: string }>;
  events: Array<{ type: string }>;
};
