#!/usr/bin/env node
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { CheckpointStore, CheckpointError, assertWorkspaceId, MAX_BODY } = require("./lib/checkpoints");
const { readSampleIssue } = require("./lib/fixture-issue");
const connector = require("./lib/github-connector");

const ROOT = __dirname;
const DEFAULT_PORT = Number(process.env.PORT || 8787);
const DEFAULT_HOST = process.env.HOST || "0.0.0.0";
const MAX_API_BODY = 300 * 1024;

const STATIC_FILES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/engine.js": { file: "engine.js", type: "text/javascript; charset=utf-8" },
  "/fixtures.js": { file: "fixtures.js", type: "text/javascript; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" }
};

function securityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
}

function sendJson(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  securityHeaders(res);
  res.writeHead(status, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  }, extraHeaders || {}));
  res.end(body);
}

function sendText(res, status, body, type) {
  securityHeaders(res);
  res.writeHead(status, {
    "Content-Type": type || "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on("data", function (chunk) {
      size += chunk.length;
      if (size > MAX_API_BODY) {
        reject(new CheckpointError("BODY_TOO_LARGE", "Request body exceeds 300 KiB.", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", function () {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) {
        reject(new CheckpointError("BODY_INVALID", "Request body is empty. Send a JSON object.", 400));
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new CheckpointError("BODY_INVALID", "Request body must be a JSON object.", 400));
          return;
        }
        resolve(parsed);
      } catch (error) {
        reject(new CheckpointError("BODY_INVALID", "Request body is not valid JSON.", 400));
      }
    });
    req.on("error", function () {
      reject(new CheckpointError("BODY_INVALID", "The request body could not be read.", 400));
    });
  });
}

function connectorOptionsFromEnv(env) {
  const options = {};
  if (env.AFTERHOURS_CONNECTOR_BASE_URL) {
    /* Explicit local mock escape hatch. Never required inside a real Sprite. */
    options.gatewayBaseUrl = env.AFTERHOURS_CONNECTOR_BASE_URL;
    options.allowAnyGateway = true;
  }
  return options;
}

function createServer(options) {
  const settings = options || {};
  const store = settings.store || new CheckpointStore(settings.dataDir || path.join(ROOT, ".afterhours"));
  const serveStatic = settings.serveStatic !== false;
  const connectorOptions = settings.connectorOptions || connectorOptionsFromEnv(process.env);

  return http.createServer(async function (req, res) {
    let url;
    try {
      url = new URL(req.url, "http://afterhours.local");
    } catch (error) {
      sendJson(res, 400, { ok: false, error: { code: "URL_INVALID", message: "Request URL is not valid." } });
      return;
    }

    try {
      if (url.pathname === "/api/health") {
        if (req.method !== "GET") return methodNotAllowed(res, "GET");
        sendJson(res, 200, { ok: true, service: "afterhours", version: "1.0.0", node: process.version });
        return;
      }

      if (url.pathname === "/api/integration/status") {
        if (req.method !== "GET") return methodNotAllowed(res, "GET");
        let connectorStatus;
        try {
          const gateway = await connector.resolveGateway(connectorOptions);
          connectorStatus = {
            available: true,
            match: gateway.match,
            provider: "github",
            mode: gateway.viaOverride ? "configured gateway" : "sprite-env lookup",
            message: gateway.viaOverride
              ? "A gateway base URL was set explicitly for this service."
              : "The Sprite can use its GitHub connector. No credential is stored here.",
            docsUrl: connector.DOCS_URL
          };
        } catch (error) {
          const info = connector.statusFromError(error);
          connectorStatus = {
            available: false,
            match: "unavailable",
            provider: "github",
            code: info.code,
            message: info.message,
            nextStep: info.nextStep,
            docsUrl: connector.DOCS_URL
          };
        }
        sendJson(res, 200, {
          ok: true,
          connector: connectorStatus,
          checkpoint: { mode: "append-only JSONL", file: "checkpoints.jsonl", hint: "Data stays on this machine." }
        });
        return;
      }

      if (url.pathname === "/api/connector/github/issue") {
        if (req.method !== "GET") return methodNotAllowed(res, "GET");
        try {
          const result = await connector.readGithubIssue(
            { repo: url.searchParams.get("repo"), number: url.searchParams.get("number") },
            connectorOptions
          );
          sendJson(res, 200, { ok: true, issue: result.issue, gateway: result.gateway });
        } catch (error) {
          const info = connector.statusFromError(error);
          sendJson(res, info.httpStatus, {
            ok: false,
            error: { code: info.code, message: info.message, nextStep: info.nextStep, retryable: info.retryable }
          });
        }
        return;
      }

      if (url.pathname === "/api/connector/sample") {
        if (req.method !== "GET") return methodNotAllowed(res, "GET");
        try {
          const issue = readSampleIssue();
          sendJson(res, 200, { ok: true, issue: issue });
        } catch (error) {
          sendJson(res, 503, {
            ok: false,
            error: { code: "SAMPLE_UNAVAILABLE", message: "The local sample issue could not be read.", nextStep: "Check fixtures/github-issue.json and try again.", retryable: true }
          });
        }
        return;
      }

      if (url.pathname === "/api/checkpoints/latest") {
        if (req.method !== "GET") return methodNotAllowed(res, "GET");
        const workspaceId = url.searchParams.get("workspaceId");
        const found = store.latest(workspaceId);
        sendJson(res, 200, {
          ok: true,
          checkpoint: found.event ? found.event.checkpoint : null,
          savedAt: found.event ? found.event.at : null,
          count: found.count,
          skippedLines: found.skippedLines.length
        });
        return;
      }

      if (url.pathname === "/api/checkpoints") {
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          if (typeof body.workspaceId !== "string") {
            throw new CheckpointError("WORKSPACE_INVALID", "workspaceId is required.");
          }
          const envelope = store.append(body.workspaceId, body.checkpoint);
          sendJson(res, 201, { ok: true, savedAt: envelope.at, checkpointId: envelope.checkpoint.id });
          return;
        }
        if (req.method === "GET") {
          const workspaceId = url.searchParams.get("workspaceId");
          const valid = assertWorkspaceId(workspaceId);
          const all = store.readAll();
          const events = all.events
            .filter(function (event) { return event.workspaceId === valid; })
            .map(function (event) {
              return { at: event.at, id: event.checkpoint.id, revision: event.checkpoint.revision, caseId: event.checkpoint.record.caseId, stage: event.checkpoint.record.stage };
            });
          sendJson(res, 200, { ok: true, events: events, count: events.length, skippedLines: all.skippedLines.length });
          return;
        }
        return methodNotAllowed(res, "GET, POST");
      }

      if (url.pathname.startsWith("/api/")) {
        sendJson(res, 404, { ok: false, error: { code: "API_NOT_FOUND", message: "No API endpoint matches this path." } });
        return;
      }

      if (!serveStatic) {
        sendText(res, 404, "Not found");
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");
        sendText(res, 405, "Method not allowed");
        return;
      }
      const entry = STATIC_FILES[url.pathname];
      if (!entry) {
        sendText(res, 404, "Not found");
        return;
      }
      const filePath = path.join(ROOT, entry.file);
      let body;
      try {
        body = fs.readFileSync(filePath);
      } catch (error) {
        sendText(res, 500, "The local file for this page is missing.");
        return;
      }
      securityHeaders(res);
      res.writeHead(200, {
        "Content-Type": entry.type,
        "Content-Length": body.length,
        "Cache-Control": "no-cache"
      });
      if (req.method === "HEAD") res.end();
      else res.end(body);
    } catch (error) {
      if (error instanceof CheckpointError) {
        sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } });
        return;
      }
      if (error instanceof connector.ConnectorError) {
        const info = connector.statusFromError(error);
        sendJson(res, info.httpStatus, { ok: false, error: { code: info.code, message: info.message, nextStep: info.nextStep, retryable: info.retryable } });
        return;
      }
      console.error("afterhours request failed:", error && error.message ? error.message : error);
      sendJson(res, 500, { ok: false, error: { code: "INTERNAL_ERROR", message: "The local service hit an unexpected error. Check its log and try again." } });
    }
  });
}

function methodNotAllowed(res, allow) {
  res.setHeader("Allow", allow);
  sendJson(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "Use " + allow + " for this endpoint." } });
}

if (require.main === module) {
  const server = createServer();
  server.listen(DEFAULT_PORT, DEFAULT_HOST, function () {
    console.log("Afterhours is serving on http://" + (DEFAULT_HOST === "0.0.0.0" ? "localhost" : DEFAULT_HOST) + ":" + DEFAULT_PORT);
    console.log("Checkpoints append to " + path.join(ROOT, ".afterhours", "checkpoints.jsonl"));
  });
}

module.exports = { createServer: createServer, STATIC_FILES: STATIC_FILES };
