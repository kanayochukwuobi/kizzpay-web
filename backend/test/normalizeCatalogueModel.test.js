import test from "node:test";
import assert from "node:assert/strict";
import { resolveDataPlanNetworkFields } from "../src/normalizeCatalogueModel.js";

const lookups = {
  byId: new Map([
    ["mtn-id", { id: "mtn-id", code: "MTN", name: "MTN Nigeria" }],
    ["airtel-id", { id: "airtel-id", code: "AIRTEL", name: "Airtel" }],
  ]),
  byCode: new Map([
    ["MTN", { id: "mtn-id", code: "MTN", name: "MTN Nigeria" }],
    ["AIRTEL", { id: "airtel-id", code: "AIRTEL", name: "Airtel" }],
  ]),
};

test("valid networkId is authoritative and repairs stale denormalized fields", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({
    networkId: "mtn-id", networkCode: "OLD", networkName: "Old network name", code: "OLD",
  }, lookups), {
    patch: { networkCode: "MTN", networkName: "MTN Nigeria" }, unresolved: false,
  });
});

test("stale networkId is recovered from a unique legacy networkCode", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({
    networkId: "deleted-id", networkCode: "MTN",
  }, lookups), {
    patch: { networkId: "mtn-id", networkCode: "MTN", networkName: "MTN Nigeria" },
    unresolved: false,
  });
});

test("legacy code is used when networkCode cannot resolve", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({ networkCode: "OLD", code: "AIRTEL" }, lookups), {
    patch: { networkId: "airtel-id", networkCode: "AIRTEL", networkName: "Airtel" },
    unresolved: false,
  });
});

test("conflicting legacy codes are left unresolved instead of guessing", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({ networkCode: "MTN", code: "AIRTEL" }, lookups), {
    patch: {}, unresolved: true,
  });
});

test("unknown codes remain unresolved", () => {
  assert.deepEqual(resolveDataPlanNetworkFields({ networkId: "missing", networkCode: "UNKNOWN" }, lookups), {
    patch: {}, unresolved: true,
  });
});

test("duplicate network codes remain unresolved when the lookup marks them ambiguous", () => {
  const ambiguousLookups = {
    byId: lookups.byId,
    // The migration deliberately removes duplicate codes from byCode.
    byCode: new Map([["AIRTEL", lookups.byCode.get("AIRTEL")]]),
  };
  assert.deepEqual(resolveDataPlanNetworkFields({ networkCode: "DUPLICATE" }, ambiguousLookups), {
    patch: {}, unresolved: true,
  });
});
