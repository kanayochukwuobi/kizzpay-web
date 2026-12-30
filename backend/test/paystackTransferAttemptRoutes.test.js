import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { Timestamp } from "firebase-admin/firestore";
import { createPaystackTransferAttemptRouter } from "../src/paystackTransferAttemptRoutes.js";

const SECRET = "synthetic-paystack-attempt-cursor-secret-32-bytes";
const attemptId = "123e4567-e89b-42d3-a456-426614174000";
const requestId = "a".repeat(64);

const safeAttempt = {
  schemaVersion: 1,
  attemptId,
  requestId,
  actorUid: "owner-admin-uid",
  operation: "otp_resend",
  status: "started",
  startedAt: "2026-12-30T10:00:00.000Z",
  // Unexpected fields must never be projected.
  transferCode: "must-not-be-exposed",
  otp: "654321",
  amountMinor: 999999,
  providerPayload: { secret: "private" },
};

const safeResult = {
  schemaVersion: 1,
  attemptId,
  requestId,
  actorUid: "owner-admin-uid",
  operation: "otp_resend",
  outcome: "provider_acknowledged",
  completedAt: "2026-12-30T10:00:02.000Z",
  providerResponse: { message: "must-not-be-exposed" },
};

async function withApi(run, {
  authenticated = true,
  authorized = true,
  readCollectionPage,
  readDocument,
  cursorSecret = SECRET,
} = {}) {
  const reads = [];
  const app = express();
  app.use("/api", createPaystackTransferAttemptRouter({
    readCollectionPage: async (...args) => {
      reads.push(["page", ...args]);
      return readCollectionPage ? readCollectionPage(...args) : {
        documents: [{ id: attemptId, data: safeAttempt }],
        hasMore: false,
        nextCursor: null,
      };
    },
    readDocument: async (...args) => {
      reads.push(["document", ...args]);
      return readDocument ? readDocument(...args) : { id: attemptId, data: safeResult };
    },
    requireFirebaseAuth(req, res, next) {
      if (!authenticated) return res.status(401).json({ error: "Authentication required." });
      req.firebaseUser = { uid: "owner-admin-uid" };
      next();
    },
    requireSuperAdmin(_req, res, next) {
      if (!authorized) return res.status(403).json({ error: "Super administrator required." });
      next();
    },
    recordReadAccess: async () => {},
    cursorSecret,
    pageSize: 2,
  }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + server.address().port, reads);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("attempt journal is bounded, super-admin only and returns a safe projection", async () => {
  await withApi(async (base, reads) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-attempts/page");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.attempts.length, 1);
    assert.deepEqual(body.attempts[0], {
      id: attemptId,
      requestId,
      actorUid: "owner-admin-uid",
      operation: "otp_resend",
      startedAt: "2026-12-30T10:00:00.000Z",
      receiptStatus: "recorded",
      providerOutcome: "provider_acknowledged",
      completedAt: "2026-12-30T10:00:02.000Z",
    });
    const serialized = JSON.stringify(body);
    for (const secret of ["must-not-be-exposed", "654321", "999999", "private"]) {
      assert.equal(serialized.includes(secret), false);
    }
    assert.deepEqual(reads[0], ["page", "paystackTransferAttempts", {
      filters: [],
      orderBy: [
        { field: "startedAt", direction: "desc" },
        { field: "__name__", direction: "desc" },
      ],
      limit: 2,
      startAfter: [],
    }]);
    assert.deepEqual(reads[1], ["document", "paystackTransferAttemptResults", attemptId]);
    assert.equal(body.hasMore, false);
    assert.equal(body.nextCursor, null);
  });
});

test("attempt journal denies unauthenticated and non-super-admin reads before touching Firestore", async () => {
  await withApi(async (base, reads) => {
    assert.equal((await fetch(base + "/api/admin/paystack-transfer-attempts/page")).status, 401);
    assert.equal(reads.length, 0);
  }, { authenticated: false });

  await withApi(async (base, reads) => {
    assert.equal((await fetch(base + "/api/admin/paystack-transfer-attempts/page")).status, 403);
    assert.equal(reads.length, 0);
  }, { authorized: false });
});

test("attempt journal rejects malformed cursors and fails closed without a cursor secret", async () => {
  await withApi(async (base, reads) => {
    assert.equal((await fetch(base + "/api/admin/paystack-transfer-attempts/page?cursor=invalid")).status, 400);
    assert.equal(reads.length, 0);
  });

  await withApi(async (base, reads) => {
    assert.equal((await fetch(base + "/api/admin/paystack-transfer-attempts/page")).status, 503);
    assert.equal(reads.length, 0);
  }, { cursorSecret: "too-short" });
});

test("missing and malformed result receipts remain unknown and malformed attempts are hidden", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-attempts/page");
    const body = await response.json();
    assert.equal(body.attempts[0].receiptStatus, "invalid");
    assert.equal(body.attempts[0].providerOutcome, "unknown");
  }, {
    readDocument: async () => ({
      id: attemptId,
      data: { ...safeResult, requestId: "wrong-request", outcome: "provider_error" },
    }),
  });

  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-attempts/page");
    const body = await response.json();
    assert.equal(body.attempts.length, 1);
    assert.equal(body.attempts[0].receiptStatus, "missing");
    assert.equal(body.attempts[0].providerOutcome, "unknown");
  }, { readDocument: async () => null });

  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-attempts/page");
    const body = await response.json();
    assert.equal(body.attempts.length, 0);
  }, {
    readCollectionPage: async () => ({
      documents: [{ id: "not-an-attempt-id", data: safeAttempt }],
      hasMore: false,
      nextCursor: null,
    }),
  });
});

test("attempt journal returns a signed cursor for the exact attempt scope", async () => {
  await withApi(async (base, reads) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-attempts/page");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.hasMore, true);
    assert.equal(typeof body.nextCursor, "string");
    const next = await fetch(base + "/api/admin/paystack-transfer-attempts/page?cursor=" + encodeURIComponent(body.nextCursor));
    assert.equal(next.status, 200);
    assert.deepEqual(reads[2][2].startAfter, [new Date("2026-12-30T10:00:00.000Z"), attemptId]);
  }, {
    readCollectionPage: async () => ({
      documents: [{ id: attemptId, data: safeAttempt }],
      hasMore: true,
      nextCursor: ["2026-12-30T10:00:00.000Z", attemptId],
    }),
    readDocument: async () => ({ id: attemptId, data: safeResult }),
  });
});


test("attempt journal paginates using real Firestore Timestamp cursor values", async () => {
  const timestamp = Timestamp.fromDate(new Date("2026-12-30T10:00:00.000Z"));
  const pageOptions = [];
  await withApi(async (base) => {
    const first = await fetch(base + "/api/admin/paystack-transfer-attempts/page");
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.hasMore, true);
    assert.equal(typeof firstBody.nextCursor, "string");

    const second = await fetch(
      base + "/api/admin/paystack-transfer-attempts/page?cursor=" + encodeURIComponent(firstBody.nextCursor),
    );
    assert.equal(second.status, 200);
    assert.equal((await second.json()).hasMore, false);

    assert.equal(pageOptions.length, 2);
    assert.ok(pageOptions[1].startAfter[0] instanceof Date);
    assert.equal(pageOptions[1].startAfter[0].toISOString(), "2026-12-30T10:00:00.000Z");
    assert.equal(pageOptions[1].startAfter[1], attemptId);
  }, {
    readCollectionPage: async (_collectionName, options) => {
      pageOptions.push(options);
      return pageOptions.length === 1
        ? {
          documents: [{ id: attemptId, data: { ...safeAttempt, startedAt: timestamp } }],
          hasMore: true,
          nextCursor: [timestamp, attemptId],
        }
        : { documents: [], hasMore: false, nextCursor: null };
    },
    readDocument: async () => null,
  });
});

test("malformed attempt timestamps are omitted without failing the whole journal page", async () => {
  await withApi(async (base) => {
    const response = await fetch(base + "/api/admin/paystack-transfer-attempts/page");
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.attempts, []);
    assert.equal(body.hasMore, false);
  }, {
    readCollectionPage: async () => ({
      documents: [{
        id: attemptId,
        data: { ...safeAttempt, startedAt: { toMillis: () => Number.MAX_SAFE_INTEGER } },
      }],
      hasMore: false,
      nextCursor: null,
    }),
    readDocument: async () => null,
  });
});
