"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const connector = require("../lib/github-connector");

const GATEWAY = "http://gateway.test/v1/gateway/github/conn_gh123";

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    text: async function () { return JSON.stringify(payload); }
  };
}

function rawIssue(overrides) {
  return Object.assign({
    number: 412,
    title: "Checkout shows 1.00 for a 1.005 subtotal",
    state: "open",
    user: { login: "octocat" },
    labels: [{ name: "bug" }, { name: "checkout" }],
    body: "Expected 1.01, received 1.00.",
    html_url: "https://github.com/acme/storefront/issues/412"
  }, overrides || {});
}

test("a connected lookup yields the gateway and a missing lookup is a clear setup state", async function () {
  const connected = connector.gatewayFromLookup({
    match: "connected",
    connector: { gateway_base_url: "http://sprite.internal/v1/gateway/github/conn_gh123/" },
    next_step: "Call the gateway."
  });
  assert.equal(connected.gatewayBaseUrl, "http://sprite.internal/v1/gateway/github/conn_gh123/");

  assert.throws(function () {
    connector.gatewayFromLookup({ match: "restricted", connector: { access_reason: "label mismatch" }, next_step: "Ask an admin." });
  }, function (error) {
    return error.code === "CONNECTOR_RESTRICTED" && /label mismatch/.test(error.message) && error.nextStep === "Ask an admin.";
  });

  assert.throws(function () { connector.gatewayFromLookup({ match: "available", next_step: "Connect it." }); }, /no connector is connected/);
  assert.throws(function () { connector.gatewayFromLookup({ match: "none" }); }, /No GitHub connector/);
  assert.throws(function () { connector.gatewayFromLookup({ match: "connected", connector: {} }); }, /gateway_base_url/);
});

test("gateway URLs are restricted to Sprites hosts unless a local test explicitly overrides", function () {
  assert.equal(connector.validateGatewayUrl("https://api.sprites.dev/v1/gateway/github/conn_1", false), "https://api.sprites.dev/v1/gateway/github/conn_1");
  assert.throws(function () { connector.validateGatewayUrl("https://evil.example/v1/gateway/github/conn_1", false); }, /not a Sprites gateway host/);
  assert.throws(function () { connector.validateGatewayUrl("http://user:pass@sprite.internal/v1", false); }, /credentials/);
  assert.equal(connector.validateGatewayUrl("http://127.0.0.1:9999/gateway", true), "http://127.0.0.1:9999/gateway");
});

test("issue requests reject path traversal before building a gateway URL", function () {
  for (const repo of ["../admin", "acme/storefront/extra", "acme storefront", "", "acme/.."]) {
    assert.throws(function () { connector.validateIssueRequest(repo, "412"); }, /owner\/name/);
  }
  for (const number of ["0", "-1", "1.2", "abc", "1/../../admin"]) {
    assert.throws(function () { connector.validateIssueRequest("acme/storefront", number); }, /positive whole number/);
  }
});

test("a good connector response is normalized and sends no Authorization header", async function () {
  let seenUrl = "";
  let seenOptions = null;
  const result = await connector.readGithubIssue(
    { repo: "acme/storefront", number: "412" },
    {
      gatewayBaseUrl: GATEWAY,
      allowAnyGateway: true,
      fetch: async function (url, options) {
        seenUrl = url;
        seenOptions = options;
        return jsonResponse(200, rawIssue());
      }
    }
  );
  assert.equal(seenUrl, GATEWAY + "/repos/acme/storefront/issues/412");
  assert.equal(seenOptions.headers.Authorization, undefined);
  assert.equal(seenOptions.redirect, "error");
  assert.equal(result.issue.source, "connector");
  assert.equal(result.issue.repository, "acme/storefront");
  assert.equal(result.issue.number, 412);
  assert.equal(result.issue.title, "Checkout shows 1.00 for a 1.005 subtotal");
  assert.deepEqual(result.issue.labels, ["bug", "checkout"]);
  assert.equal(result.issue.url, "https://github.com/acme/storefront/issues/412");
});

test("a bad connector response explains the failure and marks transient faults retryable", async function () {
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY,
      allowAnyGateway: true,
      fetch: async function () { return jsonResponse(502, { message: "bad gateway" }); }
    }),
    function (error) {
      return error.code === "PROVIDER_UNAVAILABLE" && error.retryable === true && /502/.test(error.message);
    }
  );

  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY,
      allowAnyGateway: true,
      fetch: async function () { return jsonResponse(503, {}); }
    }),
    function (error) {
      return error.code === "PROVIDER_UNAVAILABLE" && error.retryable === true;
    }
  );
});

test("404, 403, non-JSON, and a mismatched issue number are not shown as successful reads", async function () {
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
      fetch: async function () { return jsonResponse(404, { message: "Not Found" }); }
    }),
    function (error) { return error.code === "ISSUE_NOT_FOUND" && error.retryable === false; }
  );
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
      fetch: async function () { return jsonResponse(403, { message: "Forbidden" }); }
    }),
    function (error) { return error.code === "CONNECTOR_ACCESS_DENIED" && error.retryable === false; }
  );
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
      fetch: async function () { return { ok: true, status: 200, text: async function () { return "<html>gateway</html>"; } }; }
    }),
    function (error) { return error.code === "CONNECTOR_BAD_RESPONSE" && error.retryable === true; }
  );
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
      fetch: async function () { return jsonResponse(200, rawIssue({ number: 999 })); }
    }),
    function (error) { return error.code === "CONNECTOR_BAD_RESPONSE" && /#999/.test(error.message); }
  );
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
      fetch: async function () { return jsonResponse(200, { number: 412, body: "no title" }); }
    }),
    function (error) { return error.code === "CONNECTOR_BAD_RESPONSE"; }
  );
});

test("a timeout or unreachable gateway becomes a retryable connector error", async function () {
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
      fetch: async function () { const error = new Error("timed out"); error.name = "TimeoutError"; throw error; }
    }),
    function (error) { return error.code === "CONNECTOR_TIMEOUT" && error.retryable === true; }
  );
  await assert.rejects(
    connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
      gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
      fetch: async function () { throw new Error("ECONNREFUSED"); }
    }),
    function (error) { return error.code === "CONNECTOR_UNREACHABLE" && error.retryable === true; }
  );
});

test("remote issue text is treated as data, stripped of control characters, and truncated", async function () {
  const longBody = "line one\u0000\u0007\n" + "x".repeat(6000);
  const result = await connector.readGithubIssue({ repo: "acme/storefront", number: "412" }, {
    gatewayBaseUrl: GATEWAY, allowAnyGateway: true,
    fetch: async function () { return jsonResponse(200, rawIssue({ body: longBody })); }
  });
  assert.equal(result.issue.body.includes("\u0000"), false);
  assert.equal(result.issue.body.length <= 4000, true);
  assert.match(result.issue.body, /line one/);
});
