import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { classifyClose, isRetryableClose } from "./close-classification.js";

describe("classifyClose", () => {
  describe("negative cases (never retryable)", () => {
    test("a structured RPC 130 denial classifies as denied and is never retried", () => {
      for (const denied of ["version mismatch", "bad name or name in use", "reason 9"]) {
        const kind = classifyClose({ detail: "server disconnected", denied });
        assert.equal(kind, "denied");
        assert.equal(isRetryableClose(kind), false);
      }
    });

    test("our own disconnect is local and never retried", () => {
      const kind = classifyClose({ detail: "disconnected" });
      assert.equal(kind, "local");
      assert.equal(isRetryableClose(kind), false);
    });

    test("a graceful server close (kick/shutdown) is never retried", () => {
      const kind = classifyClose({ detail: "server disconnected" });
      assert.equal(kind, "server-graceful");
      assert.equal(isRetryableClose(kind), false);
    });

    test("an unrecognized detail is unknown and never retried by default", () => {
      const kind = classifyClose({ detail: "something new went wrong" });
      assert.equal(kind, "unknown");
      assert.equal(isRetryableClose(kind), false);
    });

    test("an empty-string denied field is not a denial", () => {
      assert.equal(classifyClose({ detail: "connection lost (silent peer)", denied: "" }), "connection-lost");
    });
  });

  describe("positive cases (retryable transport drops)", () => {
    test("RakNet silence and unacked-reliable teardowns are connection-lost", () => {
      assert.equal(classifyClose({ detail: "connection lost" }), "connection-lost");
      const diagnostic = "connection lost (reliable message unacknowledged; oldest sent 12s ago, 3 unacked)";
      assert.equal(classifyClose({ detail: diagnostic }), "connection-lost");
      for (const detail of ["connection lost", diagnostic]) {
        assert.equal(isRetryableClose(classifyClose({ detail })), true);
      }
    });

    test("every WebRTC transport drop reason classifies as webrtc and is retried", () => {
      for (const detail of [
        "WebRTC datachannel closed",
        "WebRTC datachannel failed",
        "WebRTC signaling socket closed (1006: )",
        "WebRTC signaling socket closed (1001: bridge shutting down)",
      ]) {
        const kind = classifyClose({ detail });
        assert.equal(kind, "webrtc");
        assert.equal(isRetryableClose(kind), true);
      }
    });

    test("a bridge that never opened classifies as bridge and is retried", () => {
      const kind = classifyClose({ detail: "bridge unreachable (ECONNREFUSED)" });
      assert.equal(kind, "bridge");
      assert.equal(isRetryableClose(kind), true);
    });
  });
});
