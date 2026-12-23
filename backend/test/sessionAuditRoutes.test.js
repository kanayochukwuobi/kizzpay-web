import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { createSessionAuditRouter } from "../src/sessionAuditRoutes.js";

async function withApi({ writeEvent, auth = (_req, _res, next) => next(), clock = () => 1_800_000_000_000 } = {}, run) {
  const app = express();
  app.use(express.json());
  app.use("/api", createSessionAuditRouter({
    requireFirebaseAuth: auth,
    writeEvent: writeEvent || (async () => {}),
    hashSecret: "session-audit-test-secret-with-more-than-32-bytes",
    clock,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { await run("http://127.0.0.1:" + server.address().port); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("records only allow-listed session actions using the authenticated UID", async () => {
  const events = [];
  await withApi({
    auth: (req, _res, next) => { req.firebaseUser = { uid: "trusted-user-uid" }; next(); },
    writeEvent: async (event) => events.push(event),
  }, async (base) => {
    const response = await fetch(base + "/api/auth/session-events", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "login_succeeded", actorUid: "forged-uid", email: "private@example.test" }),
    });
    assert.equal(response.status, 204);
    assert.equal(events.length, 1);
    assert.equal(events[0].actorUid, "trusted-user-uid");
    assert.equal(events[0].action, "login_succeeded");
    assert.equal(events[0].ipHash.length, 64);
    assert.equal("email" in events[0], false);
    assert.equal("actorUid" in JSON.parse('{"actorUid":"forged-uid"}'), true);
  });
});

test("rejects arbitrary client-supplied audit actions", async () => {
  await withApi({}, async (base) => {
    const response = await fetch(base + "/api/auth/session-events", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "admin_role_changed" }),
    });
    assert.equal(response.status, 400);
  });
});

test("requires authentication before accepting session events", async () => {
  await withApi({
    auth: (_req, res) => res.status(401).json({ error: "Authentication is required." }),
  }, async (base) => {
    const response = await fetch(base + "/api/auth/session-events", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "logout_initiated" }),
    });
    assert.equal(response.status, 401);
  });
});

test("returns a safe failure when the audit store is unavailable", async () => {
  await withApi({
    auth: (req, _res, next) => { req.firebaseUser = { uid: "user-1" }; next(); },
    writeEvent: async () => { throw new Error("private database detail"); },
  }, async (base) => {
    const response = await fetch(base + "/api/auth/session-events", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "logout_initiated" }),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Session activity could not be recorded." });
  });
});
