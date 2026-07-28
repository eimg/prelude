import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../src/db.js";
import { createInception } from "../src/store.js";
import { AuthorService } from "../src/author/service.js";
import { FakeAuthor } from "../src/author/fakeAuthor.js";
import { parseAuthorResponse } from "../src/author/parseResponse.js";
import type { Author } from "../src/author/types.js";

describe("author turn lifecycle", () => {
  it("tracks awaiting_model then ready, and rejects overlapping turns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prelude-author-"));
    const db = openDatabase(dir);
    const inception = createInception(db, {
      name: "Demo",
      brief: "",
      primerUrl: "http://127.0.0.1:8317",
      primerUserId: "",
      primerProjectId: "",
      targetWorkspacePath: "",
    });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const slowAuthor: Author = {
      async complete() {
        await gate;
        return {
          message: "Drafted intent.md",
          drafts: [{ path: "intent.md", title: "Intent", content: "# Intent\n" }],
          deletions: [],
        };
      },
    };
    const service = new AuthorService(db, () => slowAuthor);

    const { id, promise } = service.startSession(inception.id, "Draft intent");
    await new Promise((r) => setTimeout(r, 30));
    const mid = service.getSession(id);
    assert.equal(mid?.turnStatus, "awaiting_model");
    assert.equal(mid?.status, "active");

    await assert.rejects(
      () => service.sendMessage(id, "another"),
      /still generating/,
    );

    release();
    const done = await promise;
    assert.equal(done.turnStatus, "ready");
    assert.equal(done.drafts[0]?.path, "intent.md");

    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("replaces drafts on each turn so Apply cannot keep stale proposals", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prelude-author-replace-"));
    const db = openDatabase(dir);
    const inception = createInception(db, {
      name: "Demo",
      brief: "",
      primerUrl: "http://127.0.0.1:8317",
      primerUserId: "",
      primerProjectId: "",
      targetWorkspacePath: "",
    });
    let n = 0;
    const service = new AuthorService(db, () => new FakeAuthor(() => {
      n += 1;
      if (n === 1) {
        return {
          message: "first",
          drafts: [{ path: "intent.md", title: "Intent", content: "one" }],
          deletions: [],
        };
      }
      return { message: "second — no drafts", drafts: [], deletions: [] };
    }));

    const { id, promise } = service.startSession(inception.id, "first");
    await promise;
    assert.equal(service.getSession(id)?.drafts.length, 1);

    const second = await service.sendMessage(id, "list docs");
    assert.equal(second.drafts.length, 0);
    assert.equal(second.turnStatus, "ready");

    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("parseAuthorResponse surfaces warnings for dropped drafts", () => {
    const parsed = parseAuthorResponse(JSON.stringify({
      message: "Here you go",
      drafts: [{ path: "../evil", content: "x" }, { path: "ok.md", content: "# Ok\n" }],
    }));
    assert.ok(parsed);
    assert.equal(parsed.drafts.length, 1);
    assert.ok((parsed.warnings?.length ?? 0) >= 1);
  });
});
