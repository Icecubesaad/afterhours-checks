#!/usr/bin/env node
"use strict";

/* Local-only stand-in for the Sprites connector gateway.
 * It lets a reviewer exercise the browser's connector success, bad-response,
 * and Retry states without a Fly.io account. It is never used inside a Sprite.
 *
 * Terminal 1: node tools/mock-gateway.js
 * Terminal 2: AFTERHOURS_CONNECTOR_BASE_URL=http://127.0.0.1:8799/v1/gateway/github/conn_gh_sandbox node server.js
 *
 * The first issue request returns 502. The second returns the local fixture.
 * Every later request also returns the fixture. Restart to repeat the failure.
 */

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.MOCK_GATEWAY_PORT || 8799);
const HOST = "127.0.0.1";
const FIXTURE = path.join(__dirname, "..", "fixtures", "github-issue.json");
let failuresLeft = 1;

const server = http.createServer(function (req, res) {
  if (req.method !== "GET" || !/^\/v1\/gateway\/github\/[^/]+\/repos\/[^/]+\/[^/]+\/issues\/[0-9]+$/.test(req.url)) {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Not Found" }));
    return;
  }
  if (failuresLeft > 0) {
    failuresLeft -= 1;
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Mock gateway: upstream returned 502" }));
    return;
  }
  const raw = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  const issue = {
    number: raw.number,
    title: raw.title,
    state: raw.state,
    user: raw.user,
    labels: raw.labels,
    body: raw.body,
    html_url: null
  };
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(issue));
});

server.listen(PORT, HOST, function () {
  console.log("Mock connector gateway on http://" + HOST + ":" + PORT);
  console.log("The first issue request returns 502; the next returns sample issue #" + JSON.parse(fs.readFileSync(FIXTURE, "utf8")).number + ".");
});
