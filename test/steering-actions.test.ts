import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createInception, updateInception } from "../src/store.js";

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
