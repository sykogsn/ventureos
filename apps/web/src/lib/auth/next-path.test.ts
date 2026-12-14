import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  safeContinuationPath,
  safeInternalPath,
  withSafeContinuation,
} from "./next-path";

describe("safeInternalPath", () => {
  it("returns the requested app path", () => {
    assert.equal(safeInternalPath("/settings"), "/settings");
    assert.equal(safeInternalPath("/ventures/launch"), "/ventures/launch");
    assert.equal(safeInternalPath("/frigora"), "/frigora");
    assert.equal(safeInternalPath("/frigora/enter"), "/frigora/enter");
    assert.equal(
      safeInternalPath("/ventures/ven-1/work/assigned"),
      "/ventures/ven-1/work/assigned",
    );
    assert.equal(
      safeInternalPath("/ventures/ven-1/work/assigned?from=pwa"),
      "/ventures/ven-1/work/assigned?from=pwa",
    );
  });

  it("keeps an internal query string", () => {
    assert.equal(safeInternalPath("/ventures?view=board"), "/ventures?view=board");
  });

  it("preserves invitation continuation paths", () => {
    assert.equal(
      safeInternalPath("/invite?token=synthetic-invitation-token"),
      "/invite?token=synthetic-invitation-token",
    );
    assert.equal(
      safeContinuationPath("/invite?token=synthetic-invitation-token"),
      "/invite?token=synthetic-invitation-token",
    );
  });

  it("rejects missing, external, and auth paths", () => {
    assert.equal(safeInternalPath(null), "/dashboard");
    assert.equal(safeInternalPath(""), "/dashboard");
    assert.equal(safeInternalPath("https://example.com"), "/dashboard");
    assert.equal(safeInternalPath("//example.com"), "/dashboard");
    assert.equal(safeInternalPath("/\\example.com"), "/dashboard");
    assert.equal(safeInternalPath("/login"), "/dashboard");
    assert.equal(safeInternalPath("/signup"), "/dashboard");
    assert.equal(safeInternalPath("/login?next=/settings"), "/dashboard");
    assert.equal(safeInternalPath("/sw.js"), "/dashboard");
    assert.equal(safeInternalPath("/offline.html"), "/dashboard");
    assert.equal(safeInternalPath("/manifest.webmanifest"), "/dashboard");
    assert.equal(safeInternalPath("/frigora-icon/192"), "/dashboard");
    assert.equal(safeInternalPath("/%2F%2Fevil.example"), "/dashboard");
    assert.equal(safeInternalPath("/ventures/%2e%2e/%2e%2e/login"), "/dashboard");
    assert.equal(safeContinuationPath(""), null);
    assert.equal(safeContinuationPath("https://evil.example"), null);
    assert.equal(safeContinuationPath("/login"), null);
  });

  it("appends a safe continuation onto auth recovery paths", () => {
    assert.equal(
      withSafeContinuation("/forgot-password/sent", "/invite?token=abc"),
      "/forgot-password/sent?next=%2Finvite%3Ftoken%3Dabc",
    );
    assert.equal(
      withSafeContinuation("/login?reset=1", "/invite?token=abc"),
      "/login?reset=1&next=%2Finvite%3Ftoken%3Dabc",
    );
    assert.equal(withSafeContinuation("/login?reset=1", "https://evil.example"), "/login?reset=1");
    assert.equal(withSafeContinuation("/login?reset=1", null), "/login?reset=1");
  });
});
