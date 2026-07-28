import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.js";
import { createInception, getInception } from "../src/store.js";

describe("Prelude database migrations", () => {
  const dataDirs: string[] = [];

  after(() => {
    for (const dataDir of dataDirs) rmSync(dataDir, { recursive: true, force: true });
  });

  it("moves only the former default Primer URL to Primer's chronological port", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "prelude-port-migration-"));
    dataDirs.push(dataDir);
    const old = openDatabase(dataDir);
    const migrated = createInception(old, {
      name: "Old default",
      brief: "",
      targetWorkspacePath: "",
      primerUrl: "http://127.0.0.1:8318",
      primerUserId: "",
      primerProjectId: "",
    });
    const custom = createInception(old, {
      name: "Custom Primer",
      brief: "",
      targetWorkspacePath: "",
      primerUrl: "http://primer.internal:9000",
      primerUserId: "",
      primerProjectId: "",
    });
    old.pragma("user_version = 0");
    old.close();

    const reopened = openDatabase(dataDir);
    assert.equal(getInception(reopened, migrated.id)?.primerUrl, "http://127.0.0.1:8317");
    assert.equal(getInception(reopened, custom.id)?.primerUrl, "http://primer.internal:9000");
    reopened.close();
  });
});
