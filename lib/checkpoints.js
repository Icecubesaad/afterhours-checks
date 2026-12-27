"use strict";

const fs = require("fs");
const path = require("path");

const MAX_BODY = 256 * 1024;
const ID_PATTERN = /^[A-Za-z0-9_-]{6,100}$/;
const WORKSPACE_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

class CheckpointError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = "CheckpointError";
    this.code = code;
    this.status = status || 400;
  }
}

function assertWorkspaceId(value) {
  const id = String(value || "");
  if (!WORKSPACE_PATTERN.test(id)) {
    throw new CheckpointError("WORKSPACE_INVALID", "workspaceId must be 1 to 80 letters, digits, hyphens or underscores.");
  }
  return id;
}

function validateCheckpoint(checkpoint) {
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint)) {
    throw new CheckpointError("CHECKPOINT_INVALID", "checkpoint must be an object.");
  }
  if (!ID_PATTERN.test(String(checkpoint.id || ""))) {
    throw new CheckpointError("CHECKPOINT_INVALID", "checkpoint.id must be 6 to 100 letters, digits, hyphens or underscores.");
  }
  if (!Number.isInteger(checkpoint.revision) || checkpoint.revision < 1) {
    throw new CheckpointError("CHECKPOINT_INVALID", "checkpoint.revision must be a positive integer.");
  }
  if (!checkpoint.record || typeof checkpoint.record !== "object" || Array.isArray(checkpoint.record)) {
    throw new CheckpointError("CHECKPOINT_INVALID", "checkpoint.record must be an object.");
  }
  if (checkpoint.record.caseId && !["checkout-rounding", "expiry-boundary", "empty-basket"].includes(checkpoint.record.caseId)) {
    throw new CheckpointError("CHECKPOINT_INVALID", "checkpoint.record.caseId is not a known local case.");
  }
  const serialized = JSON.stringify(checkpoint);
  if (Buffer.byteLength(serialized, "utf8") > MAX_BODY) {
    throw new CheckpointError("CHECKPOINT_TOO_LARGE", "checkpoint exceeds the 256 KiB limit.", 413);
  }
  return checkpoint;
}

class CheckpointStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, "checkpoints.jsonl");
  }

  ensureDir() {
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  /* Append one complete JSON line. No earlier line is ever edited. */
  append(workspaceId, checkpoint) {
    const workspace = assertWorkspaceId(workspaceId);
    validateCheckpoint(checkpoint);
    this.ensureDir();
    const envelope = {
      v: 1,
      type: "checkpoint.saved",
      at: new Date().toISOString(),
      workspaceId: workspace,
      checkpoint: checkpoint
    };
    fs.appendFileSync(this.file, JSON.stringify(envelope) + "\n", { encoding: "utf8", flag: "a" });
    return envelope;
  }

  readAll() {
    let text;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return { events: [], skippedLines: [] };
      throw error;
    }
    const events = [];
    const skippedLines = [];
    text.split(/\r?\n/).forEach(function (line, index) {
      if (!line.trim()) return;
      try {
        const parsed = JSON.parse(line);
        if (parsed && parsed.v === 1 && parsed.type === "checkpoint.saved" && parsed.workspaceId && parsed.checkpoint) {
          events.push(parsed);
        } else {
          skippedLines.push(index + 1);
        }
      } catch (error) {
        skippedLines.push(index + 1);
      }
    });
    return { events: events, skippedLines: skippedLines };
  }

  latest(workspaceId) {
    const workspace = assertWorkspaceId(workspaceId);
    const all = this.readAll();
    let found = null;
    for (const event of all.events) {
      if (event.workspaceId === workspace) found = event;
    }
    return {
      event: found,
      count: all.events.filter(function (item) { return item.workspaceId === workspace; }).length,
      skippedLines: all.skippedLines
    };
  }
}

module.exports = {
  CheckpointStore: CheckpointStore,
  CheckpointError: CheckpointError,
  validateCheckpoint: validateCheckpoint,
  assertWorkspaceId: assertWorkspaceId,
  MAX_BODY: MAX_BODY
};
