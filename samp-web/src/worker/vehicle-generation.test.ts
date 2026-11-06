import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { isMainToWorkerMessage } from "./protocol.js";

const types = ["vehicleState", "passengerState", "unoccupiedState", "trailerState"];
const state = { vehicleId: 5, seat: 1, position: { x: 10, y: 20, z: 13 } };

describe("local-only vehicle generation publication", () => {
  describe("negative cases", () => {
    test("rejects malformed generation instead of letting stale state bypass lifetime validation", () => {
      for (const type of types) {
        for (const streamGeneration of [0, -1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "2", null])
          assert.equal(isMainToWorkerMessage({ type, state: { ...state, streamGeneration } }), false, type + ": " + streamGeneration);
      }
    });
  });
  describe("positive cases", () => {
    test("accepts real generations, legacy unversioned callers and explicit cleared state", () => {
      for (const type of types) {
        assert.equal(isMainToWorkerMessage({ type, state: { ...state, streamGeneration: 2 } }), true, type);
        assert.equal(isMainToWorkerMessage({ type, state }), true, type);
        assert.equal(isMainToWorkerMessage({ type, state: null }), true, type);
      }
    });
  });
});
