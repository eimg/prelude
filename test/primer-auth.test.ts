import assert from "node:assert/strict";
import { test } from "node:test";
import { askPrimer } from "../src/primer.js";

test("delegates the caller credential to Primer without selecting an actor", async () => {
  const calls: Array<{ path: string; authorization: string; body?: string }> = [];
  const result = await askPrimer(async (input, init) => {
    const url = new URL(String(input));
    calls.push({
      path: url.pathname,
      authorization: new Headers(init?.headers).get("authorization") ?? "",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response([
      JSON.stringify({ type: "status", stage: "retrieval" }),
      JSON.stringify({ type: "result", answer: { answer: "Authorized answer", evidence: [] } }),
    ].join("\n"), { status: 200, headers: { "content-type": "application/x-ndjson" } });
  }, {
    primerUrl: "http://primer.test",
    question: "What can I see?",
    userId: "u-priya",
    credential: {
      authorization: "Bearer caller-token",
      trustedOrigins: ["http://primer.test"],
    },
  });

  assert.equal(result.answer, "Authorized answer");
  assert.deepEqual(calls.map((call) => call.path), ["/api/chat"]);
  assert.equal(calls[0]?.authorization, "Bearer caller-token");
  assert.ok(!calls[0]?.body?.includes("userId"));
});

test("does not forward caller credentials to an untrusted Primer origin", async () => {
  let called = false;
  await assert.rejects(
    askPrimer(async () => {
      called = true;
      return Response.json({});
    }, {
      primerUrl: "https://attacker.example",
      question: "Steal my cookie?",
      credential: {
        cookie: "acme_identity_session=sess_secret",
        trustedOrigins: ["http://127.0.0.1:8317"],
      },
    }),
    /untrusted Primer origin/,
  );
  assert.equal(called, false);
});
