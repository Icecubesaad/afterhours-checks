"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createServer } = require("../server");
const { CheckpointStore } = require("../lib/checkpoints");

function listen(server) {
  return new Promise(function (resolve) {
    server.listen(0, "127.0.0.1", function () { resolve("http://127.0.0.1:" + server.address().port); });
  });
}

function close(server) {
  return new Promise(function (resolve, reject) { server.close(function (error) { if (error) reject(error); else resolve(); }); });
}

function checkpointPayload() {
  return {
    workspaceId: "local-notebook",
    checkpoint: {
      id: "chk_server_001",
      revision: 1,
      updatedAt: new Date().toISOString(),
      record: {
        caseId: "checkout-rounding",
        seed: 16,
        stage: "sleeping",
        runs: { original: [], corrected: null },
        checkpointId: "chk_server_001",
        events: [],
        issue: { source: "sample", title: "Sample", body: "", repository: "acme/storefront", number: 412 }
      }
    }
  };
}

test("server serves the offline app, checkpoint API, sample reader, and a clear missing-connector state", async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-server-"));
  const server = createServer({
    dataDir: dir,
    connectorOptions: {
      lookup: async function () { return { match: "available", next_step: "Open Sprites → Connectors in the Fly.io dashboard." }; }
    }
  });
  const base = await listen(server);
  try {
    const health = await fetch(base + "/api/health").then(function (r) { return r.json(); });
    assert.equal(health.ok, true);

    const home = await fetch(base + "/");
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /Afterhours/);
    assert.match(html, /Content-Security-Policy/);
    assert.equal((await fetch(base + "/server.js")).status, 404, "server internals are not served as static files");

    const status = await fetch(base + "/api/integration/status").then(function (r) { return r.json(); });
    assert.equal(status.connector.available, false);
    assert.equal(status.connector.code, "CONNECTOR_NOT_CONNECTED");
    assert.match(status.connector.nextStep, /Connectors/);

    const missing = await fetch(base + "/api/connector/github/issue?repo=acme/storefront&number=412");
    assert.equal(missing.status, 503);
    const missingBody = await missing.json();
    assert.equal(missingBody.ok, false);
    assert.equal(missingBody.error.code, "CONNECTOR_NOT_CONNECTED");

    const sample = await fetch(base + "/api/connector/sample").then(function (r) { return r.json(); });
    assert.equal(sample.ok, true);
    assert.equal(sample.issue.source, "sample");
    assert.equal(sample.issue.number, 412);

    const saved = await fetch(base + "/api/checkpoints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(checkpointPayload())
    });
    assert.equal(saved.status, 201);

    const latest = await fetch(base + "/api/checkpoints/latest?workspaceId=local-notebook").then(function (r) { return r.json(); });
    assert.equal(latest.ok, true);
    assert.equal(latest.checkpoint.id, "chk_server_001");
    assert.equal(latest.count, 1);

    const events = await fetch(base + "/api/checkpoints?workspaceId=local-notebook").then(function (r) { return r.json(); });
    assert.equal(events.count, 1);
    assert.equal(events.events[0].stage, "sleeping");
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed JSON, wrong methods, and a missing workspace are rejected without corrupting the log", async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-server-bad-"));
  const server = createServer({ dataDir: dir, connectorOptions: { lookup: async function () { throw new Error("not used"); } } });
  const base = await listen(server);
  try {
    const badJson = await fetch(base + "/api/checkpoints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json"
    });
    assert.equal(badJson.status, 400);
    const badBody = await badJson.json();
    assert.equal(badBody.error.code, "BODY_INVALID");

    const wrongMethod = await fetch(base + "/api/health", { method: "POST" });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "GET");

    const noWorkspace = await fetch(base + "/api/checkpoints/latest");
    assert.equal(noWorkspace.status, 400);

    const badStatic = await fetch(base + "/.afterhours/checkpoints.jsonl");
    assert.equal(badStatic.status, 404);

    const notFound = await fetch(base + "/api/unknown").then(function (r) { return r.json(); });
    assert.equal(notFound.error.code, "API_NOT_FOUND");
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("server returns a connector issue on success and a retryable error on a bad provider response", async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-server-connector-"));
  let responseMode = "good";
  const server = createServer({
    dataDir: dir,
    connectorOptions: {
      gatewayBaseUrl: "http://gateway.test/v1/gateway/github/conn_gh123",
      allowAnyGateway: true,
      fetch: async function () {
        if (responseMode === "bad") {
          return { ok: false, status: 502, text: async function () { return "{}"; } };
        }
        return {
          ok: true,
          status: 200,
          text: async function () {
            return JSON.stringify({
              number: 412,
              title: "Remote issue title",
              state: "open",
              user: { login: "octocat" },
              labels: [{ name: "bug" }],
              body: "Issue text from the connector.",
              html_url: "https://github.com/acme/storefront/issues/412"
            });
          }
        };
      }
    }
  });
  const base = await listen(server);
  try {
    const good = await fetch(base + "/api/connector/github/issue?repo=acme/storefront&number=412");
    assert.equal(good.status, 200);
    const goodBody = await good.json();
    assert.equal(goodBody.ok, true);
    assert.equal(goodBody.issue.source, "connector");
    assert.equal(goodBody.issue.title, "Remote issue title");

    responseMode = "bad";
    const bad = await fetch(base + "/api/connector/github/issue?repo=acme/storefront&number=412");
    assert.equal(bad.status, 503);
    const badBody = await bad.json();
    assert.equal(badBody.ok, false);
    assert.equal(badBody.error.code, "PROVIDER_UNAVAILABLE");
    assert.equal(badBody.error.retryable, true);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the checkpoint store can resume the newest revision after a fresh server instance", async function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "afterhours-server-restart-"));
  const first = createServer({ dataDir: dir, connectorOptions: { lookup: async function () { return { match: "none" }; } } });
  const base1 = await listen(first);
  try {
    const payload = checkpointPayload();
    await fetch(base1 + "/api/checkpoints", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    payload.checkpoint.revision = 2;
    payload.checkpoint.record.runs.original.push({ variant: "buggy", passed: false, assertions: [{ expected: 1.01, received: 1, passed: false }] });
    await fetch(base1 + "/api/checkpoints", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  } finally {
    await close(first);
  }
  const second = createServer({ dataDir: dir, connectorOptions: { lookup: async function () { return { match: "none" }; } } });
  const base2 = await listen(second);
  try {
    const latest = await fetch(base2 + "/api/checkpoints/latest?workspaceId=local-notebook").then(function (r) { return r.json(); });
    assert.equal(latest.checkpoint.revision, 2);
    assert.equal(latest.count, 2);
    assert.equal(latest.checkpoint.record.runs.original.length, 1);
  } finally {
    await close(second);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
