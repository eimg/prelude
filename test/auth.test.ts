import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { createApp } from "../src/app.js";
import {
  PreludeAuthError,
  createAcmeIdentityAuthAdapter,
  type AuthRequest,
  type PreludeAuthAdapter,
  type PreludePrincipal as Principal,
} from "../src/auth.js";
import { openDatabase } from "../src/db.js";

const HEADER = "authorization";

describe("Prelude identity permissions", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "prelude-auth-"));
  const db = openDatabase(dataDir);
  const principals: Record<string, string[]> = {
    admin: ["*"],
    viewer: ["prelude.read"],
    member: ["prelude.write", "primer.ask"],
    discussant: ["prelude.discuss"],
    curator: ["prelude.context"],
    exporter: ["prelude.export"],
    steering: ["prelude.steering.export"],
    receiver: ["prelude.steering.receive"],
  };
  const resolve = async (options: AuthRequest): Promise<Principal> => {
    const username = options.authorization ?? "admin";
    if (username === "signed-out") {
      throw new PreludeAuthError("Authentication required", "unauthenticated");
    }
    if (username === "outage") {
      throw new PreludeAuthError("Authentication provider unreachable", "unavailable");
    }
    return principal(username, principals[username] ?? []);
  };
  const authAdapter: PreludeAuthAdapter = {
    provider: "test",
    resolve,
    async signIn() {
      return {
        status: 201,
        body: { principal: principal("member", principals.member) },
        setCookie: "prelude_test_session=sess_test; HttpOnly; SameSite=Lax; Path=/",
      };
    },
    async signOut() {
      return { status: 200, body: { signedOut: true } };
    },
  };
  const app = createApp({
    db,
    dataDir,
    authAdapter,
  });

  before(async () => {
    await request(app)
      .post("/api/inceptions")
      .send({ name: "Permission test", brief: "A complete brief." })
      .expect(201);
  });

  after(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("requires a principal and distinguishes an identity outage", async () => {
    await request(app).get("/api/inceptions").set(HEADER, "signed-out").expect(401);
    await request(app).get("/api/inceptions").set(HEADER, "outage").expect(503);
    await request(app).get("/api/health").set(HEADER, "signed-out").expect(200);
  });

  it("proxies browser sign-in cookies and blocks cross-origin writes", async () => {
    const signedIn = await request(app)
      .post("/api/auth/session")
      .send({ username: "member", password: "member" })
      .expect(201);
    assert.match(String(signedIn.headers["set-cookie"]), /prelude_test_session=sess_test/);

    await request(app)
      .post("/api/auth/session")
      .set("origin", "https://malicious.example")
      .send({ username: "member", password: "member" })
      .expect(403);
  });

  it("keeps viewers read-only and lets write-capable custom roles read their work", async () => {
    await request(app).get("/api/inceptions").set(HEADER, "viewer").expect(200);
    const blocked = await request(app)
      .post("/api/inceptions")
      .set(HEADER, "viewer")
      .send({ name: "Nope" })
      .expect(403);
    assert.match(blocked.body.error, /prelude\.write/);

    await request(app).get("/api/inceptions").set(HEADER, "member").expect(200);
    await request(app)
      .post("/api/inceptions")
      .set(HEADER, "member")
      .send({ name: "Member draft" })
      .expect(201);
  });

  it("keeps discussion, context, export, and Primer gates independent", async () => {
    const topic = await request(app)
      .post("/api/inceptions/1/discussions")
      .set(HEADER, "discussant")
      .send({ title: "A bounded topic", body: "Discuss this.", includeInContext: false })
      .expect(201);

    await request(app)
      .post("/api/inceptions/1/discussions")
      .set(HEADER, "discussant")
      .send({ title: "No context", includeInContext: true })
      .expect(403);

    await request(app)
      .patch(`/api/discussions/${topic.body.id}`)
      .set(HEADER, "curator")
      .send({ includeInContext: true })
      .expect(200);

    await request(app).post("/api/inceptions/1/export").set(HEADER, "member").expect(403);
    await request(app).post("/api/inceptions/1/export").set(HEADER, "exporter").expect(201);

    await request(app)
      .post("/api/inceptions/1/primer/ask")
      .set(HEADER, "exporter")
      .send({ question: "Can I ask?" })
      .expect(403);
  });

  it("keeps the Steering action credential narrower than ordinary export access", async () => {
    const action = {
      schemaVersion: "acme.steering.action.v1", requestId: "auth-test", caseId: "case", decisionId: "decision",
      actionKey: "prelude.package_accepted_export", resource: { type: "inception", id: "9999", expectedRevision: "1" },
    };
    await request(app).post("/api/steering/actions").set(HEADER, "exporter").send(action).expect(403);
    await request(app).post("/api/steering/actions").set(HEADER, "steering").send(action).expect(404);
    await request(app).post("/api/inceptions/1/export").set(HEADER, "steering").expect(403);
    await request(app).post("/api/steering/decisions").set(HEADER, "steering").send({}).expect(403);
    await request(app).post("/api/steering/decisions").set(HEADER, "receiver").send({}).expect(400);
    await request(app).post("/api/steering/actions").set(HEADER, "receiver").send(action).expect(403);
  });
});

it("translates an optional HTTP provider without importing its package", async () => {
  let authorization = "";
  const adapter = createAcmeIdentityAuthAdapter({
    baseUrl: "http://identity.example",
    fetchFn: async (_input, init) => {
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({
        schemaVersion: "acme.principal.v1",
        sub: "service:9",
        iss: "acme-identity",
        username: "prelude-bot",
        displayName: "Prelude bot",
        email: "",
        roles: ["operator"],
        permissions: ["prelude.export"],
        kind: "service",
        authMode: "local",
      });
    },
  });
  const resolved = await adapter.resolve({ authorization: "Bearer svc_test" });
  assert.equal(authorization, "Bearer svc_test");
  assert.equal(resolved.id, "service:9");
  assert.equal(resolved.kind, "service");
  assert.deepEqual(resolved.permissions, ["prelude.export"]);
});

function principal(username: string, permissions: string[]): Principal {
  return {
    id: `test:${username}`,
    issuer: "test",
    username,
    displayName: username,
    email: `${username}@acme.local`,
    roles: [username],
    permissions,
    kind: "development",
  };
}
