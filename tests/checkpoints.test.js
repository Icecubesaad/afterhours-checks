"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { CheckpointStore, CheckpointError } = require("../lib/checkpoints");

function sampleCheckpoint(id, revision, stage) {
  return {
    id: id,
    revision: revision,
    updatedAt: new Date(1700000000000 + revision * 1000).toISOString(),
    record: {
      caseId: "checkout-rounding",
      seed: 16,
      stage: stage || "sleeping",
      runs: { original: [], corrected: null },
      checkpointId: id,
      events: [],
      issue: { source: "sample", title: "Sample", body: "", repository: "acme/storefront", number: 412 }
    }
  };
}

test("checkpoints append as JSONL and the latest resume wins", function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-checkpoints-"));
  const store = new CheckpointStore(dir);
  store.append("local-notebook", sampleCheckpoint("chk_first_001", 1, "attempted"));
  store.append("other", sampleCheckpoint("chk_other_001", 1, "attempted"));
  store.append("local-notebook", sampleCheckpoint("chk_first_001", 2, "sleeping"));

  const lines = fs.readFileSync(store.file, "utf8").trim().split("\n");
  assert.equal(lines.length, 3, "no earlier event is edited or removed");
  const latest = store.latest("local-notebook");
  assert.equal(latest.count, 2);
  assert.equal(latest.event.checkpoint.revision, 2);
  assert.equal(latest.event.checkpoint.record.stage, "sleeping");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a corrupt JSONL line is skipped without losing later checkpoints", function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-corrupt-"));
  const store = new CheckpointStore(dir);
  store.append("local-notebook", sampleCheckpoint("chk_good_001", 1));
  fs.appendFileSync(store.file, "{this is not json\n");
  store.append("local-notebook", sampleCheckpoint("chk_good_001", 2, "complete"));
  const latest = store.latest("local-notebook");
  assert.equal(latest.event.checkpoint.revision, 2);
  assert.equal(latest.skippedLines.length >= 1, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("checkpoint validation rejects bad workspace, id, and oversized payloads", function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-invalid-"));
  const store = new CheckpointStore(dir);
  assert.throws(function () { store.append("../escape", sampleCheckpoint("chk_first_001", 1)); }, CheckpointError);
  assert.throws(function () { store.append("local", sampleCheckpoint("x", 1)); }, CheckpointError);
  const big = sampleCheckpoint("chk_big_0001", 1);
  big.record.padding = "x".repeat(300 * 1024);
  assert.throws(function () { store.append("local", big); }, function (error) {
    return error instanceof CheckpointError && error.code === "CHECKPOINT_TOO_LARGE";
  });
  assert.equal(fs.existsSync(store.file), false, "invalid events never create a file");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a first run with no checkpoint file reads as empty", function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-empty-"));
  const store = new CheckpointStore(dir);
  const latest = store.latest("local-notebook");
  assert.equal(latest.event, null);
  assert.equal(latest.count, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
