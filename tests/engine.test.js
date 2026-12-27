"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../engine");

test("checkout rounding fails twice for seed 16 and passes after the patch", function () {
  const first = E.runCheck("checkout-rounding", "buggy", "16");
  const second = E.runCheck("checkout-rounding", "buggy", "16");
  const fixed = E.runCheck("checkout-rounding", "fixed", "16");
  assert.equal(first.ok, true);
  assert.equal(first.passed, false);
  assert.equal(second.passed, false);
  assert.deepEqual(first.assertions, second.assertions, "same seed and variant must repeat exactly");
  assert.equal(first.assertions[0].expected, 1.01);
  assert.equal(first.assertions[0].received, 1);
  assert.equal(fixed.passed, true);
  assert.equal(E.buildPatch("checkout-rounding", false).includes("Number.EPSILON"), true);
});

test("the flaky expiry case is controlled by a reproducible seed and has a passing seed", function () {
  const failingA = E.runCheck("expiry-boundary", "buggy", "2026");
  const failingB = E.runCheck("expiry-boundary", "buggy", "2026");
  const passing = E.runCheck("expiry-boundary", "buggy", "7");
  const afterFix = E.runCheck("expiry-boundary", "fixed", "2026");
  assert.equal(failingA.passed, false);
  assert.deepEqual(failingA.assertions, failingB.assertions);
  assert.equal(passing.passed, true);
  assert.equal(afterFix.passed, true);
  assert.match(failingA.assertions[0].input, /12:00:00/);
  assert.match(passing.assertions[0].input, /11:58:00/);
});

test("the empty basket is a genuine passing control and receives no patch", function () {
  const buggy = E.runCheck("empty-basket", "buggy", "3");
  const fixed = E.runCheck("empty-basket", "fixed", "3");
  assert.equal(buggy.passed, true);
  assert.equal(fixed.passed, true);
  assert.equal(E.buildPatch("empty-basket", true), "");
  assert.equal(E.buildPatch("empty-basket", false), "");
});

test("seed input rejects malformed and out-of-range values with one useful message", function () {
  for (const value of ["", "banana", "-1", "1.5", "4294967296", "1e3"]) {
    const parsed = E.parseSeed(value);
    assert.equal(parsed.ok, false, value + " should be rejected");
    assert.equal(parsed.error, "Seed must be a whole number from 0 to 4294967295.");
  }
  assert.deepEqual(E.parseSeed(" 0x10 "), { ok: true, seed: 16 });
  assert.deepEqual(E.parseSeed("4294967295"), { ok: true, seed: 4294967295 });
});

test("an unknown case or variant returns an error instead of throwing", function () {
  assert.equal(E.runCheck("missing", "buggy", "1").ok, false);
  assert.equal(E.runCheck("checkout-rounding", "other", "1").ok, false);
});

test("timeline evidence states follow the checkpoint and resume stages", function () {
  const definition = E.getCase("checkout-rounding");
  const run = E.runCheck("checkout-rounding", "buggy", "16");
  const fixed = E.runCheck("checkout-rounding", "fixed", "16");
  const record = {
    caseId: "checkout-rounding",
    seed: 16,
    stage: "sleeping",
    checkpointId: "chk_test_123456",
    runs: { original: [run, run], corrected: null },
    raisedAt: null,
    events: []
  };
  const issue = { source: "sample" };
  let markers = E.timelineMarkers(definition, record, issue);
  assert.equal(markers.find(function (m) { return m.id === "attempt-1"; }).state, "failed");
  assert.equal(markers.find(function (m) { return m.id === "attempt-2"; }).state, "failed");
  assert.equal(markers.find(function (m) { return m.id === "sleep"; }).state, "done");
  assert.equal(markers.find(function (m) { return m.id === "corrected"; }).state, "planned");

  record.stage = "complete";
  record.resumedAt = new Date().toISOString();
  record.runs.corrected = fixed;
  markers = E.timelineMarkers(definition, record, issue);
  assert.equal(markers.find(function (m) { return m.id === "wake"; }).state, "done");
  assert.equal(markers.find(function (m) { return m.id === "corrected"; }).state, "passed");
});

test("handoff contains expected and received, the patch, chronology, and a next decision", function () {
  const run = E.runCheck("checkout-rounding", "buggy", "16");
  const fixed = E.runCheck("checkout-rounding", "fixed", "16");
  const record = {
    caseId: "checkout-rounding",
    seed: 16,
    stage: "complete",
    checkpointId: "chk_test_123456",
    runs: { original: [run, run], corrected: fixed },
    events: [{ at: "2026-12-27T06:11:00.000Z", kind: "Corrected run", text: "Passed." }]
  };
  const markdown = E.handoffMarkdown(record, { source: "sample", repository: "acme/storefront", number: 412, title: "Checkout rounding issue", body: "Expected 1.01, received 1.00." });
  assert.match(markdown, /Reproduced twice with the same seed: yes/);
  assert.match(markdown, /expected 1\.01, received 1\.00/);
  assert.match(markdown, /\+  return Math\.round\(\(amount \+ Number\.EPSILON\)/);
  assert.match(markdown, /## Next decision/);
  assert.match(markdown, /The patch was never applied automatically/);
});
