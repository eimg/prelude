import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createInception, getInception, updateInception } from "../src/store.js";

let dataDir: string;
let db: ReturnType<typeof openDatabase>;
before(() => { dataDir = mkdtempSync(join(tmpdir(), "prelude-steering-")); db = openDatabase(dataDir); });
after(() => { db.close(); rmSync(dataDir, { recursive: true, force: true }); });

it("applies and deduplicates the accepted-export Steering action", async () => {
  const inception = createInception(db, { name: "Action test", brief: "Ready" });
  const accepted = updateInception(db, inception.id, { status: "accepted" })!;
  const app = createApp({ db, dataDir });
  const body = {
    schemaVersion: "acme.steering.action.v1", requestId: "req-1", caseId: "case-1", decisionId: "decision-1",
    actionKey: "prelude.package_accepted_export",
    resource: { type: "inception", id: String(accepted.id), expectedRevision: String(accepted.updatedAt) },
  };
  const applied = await request(app).post("/api/steering/actions").send(body).expect(200);
  assert.equal(applied.body.status, "applied");
  const duplicate = await request(app).post("/api/steering/actions").send(body).expect(200);
  assert.equal(duplicate.body.status, "already_applied");
});

it("records a Steering disposition without choosing Prelude's next transition", async () => {
  const inception = createInception(db, { name: "Decision test", brief: "Needs refinement" });
  const accepted = updateInception(db, inception.id, { status: "accepted" })!;
  const app = createApp({ db, dataDir });
  const body = decisionBody("prelude.package_accepted_export", "inception", String(accepted.id), String(accepted.updatedAt));
  const recorded = await request(app).post("/api/steering/decisions").send(body).expect(202);
  assert.equal(recorded.body.status, "recorded");
  await request(app).post("/api/steering/decisions").send(body).expect(200).expect(({ body: duplicate }) => {
    assert.equal(duplicate.status, "already_recorded");
  });
  const listed = await request(app).get(`/api/steering/decisions?resourceType=inception&resourceId=${accepted.id}`).expect(200);
  assert.equal(listed.body.items[0].resolution, "request_revision");
  assert.equal(listed.body.items[0].rationale, "Clarify the operating constraints.");
  assert.equal(getInception(db, accepted.id)?.status, "accepted");
  const detail = await request(app).get(`/api/inceptions/${accepted.id}`).expect(200);
  assert.equal(detail.body.steeringDecisions[0].decisionId, body.decisionId);
});

function decisionBody(actionKey: string, type: string, id: string, expectedRevision: string) {
  return {
    schemaVersion: "acme.steering.decision.v1", decisionId: `decision-${id}`, caseId: `case-${id}`,
    actionKey, resolution: "request_revision", rationale: "Clarify the operating constraints.",
    decidedAt: "2026-08-03T00:00:00.000Z",
    actor: { id: "identity:admin", issuer: "acme-identity", username: "admin", displayName: "Administrator", kind: "human" },
    resource: { type, id, expectedRevision },
  };
}
