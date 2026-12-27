"use strict";

const { execFile } = require("child_process");
const { normalizeIssue } = require("./issue-format");

const DOCS_URL = "https://docs.fly.io/sprites/sprites-2/connectors";
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ALLOWED_SPRITE_HOSTS = new Set(["sprite.internal", "api.sprites.dev"]);

class ConnectorError extends Error {
  constructor(code, message, nextStep, options) {
    super(message);
    this.name = "ConnectorError";
    this.code = code;
    this.nextStep = nextStep || "";
    this.status = options && options.status ? options.status : 503;
    this.retryable = Boolean(options && options.retryable);
  }
}

function runSpriteEnv() {
  return new Promise(function (resolve, reject) {
    execFile(
      "sprite-env",
      ["connectors", "find", "github"],
      { timeout: 6000, maxBuffer: 128 * 1024, windowsHide: true },
      function (error, stdout, stderr) {
        if (error) {
          const missing = error.code === "ENOENT";
          reject(new ConnectorError(
            missing ? "CONNECTOR_COMMAND_MISSING" : "CONNECTOR_LOOKUP_FAILED",
            missing
              ? "sprite-env is not on this machine's PATH, so no GitHub connector can be discovered."
              : "The sprite-env connector lookup failed before returning a gateway URL.",
            missing
              ? "Run this service inside a Fly.io Sprite, or set a gateway URL only for a local mock test."
              : "Run `sprite-env connectors find github` in the Sprite and check the connection policy.",
            { status: 503, retryable: true }
          ));
          return;
        }
        if (stderr && stderr.trim() && !stdout.trim()) {
          reject(new ConnectorError(
            "CONNECTOR_LOOKUP_FAILED",
            "sprite-env wrote an error instead of a connector result.",
            "Run `sprite-env connectors find github` in the Sprite and check the output.",
            { status: 503, retryable: true }
          ));
          return;
        }
        let parsed;
        try {
          parsed = JSON.parse(stdout);
        } catch (parseError) {
          reject(new ConnectorError(
            "CONNECTOR_LOOKUP_BAD_RESPONSE",
            "sprite-env returned output that was not JSON.",
            "Check the sprite-env version inside the Sprite, then run `sprite-env connectors find github` by hand.",
            { status: 503, retryable: true }
          ));
          return;
        }
        resolve(parsed);
      }
    );
  });
}

function gatewayFromLookup(result) {
  if (!result || typeof result !== "object") {
    throw new ConnectorError(
      "CONNECTOR_LOOKUP_BAD_RESPONSE",
      "The connector lookup returned no result object.",
      "Run `sprite-env connectors find github` in the Sprite and check the output.",
      { status: 503, retryable: true }
    );
  }
  const match = result.match;
  if (match === "connected") {
    const connector = result.connector;
    const gateway = connector && connector.gateway_base_url;
    if (typeof gateway !== "string" || !gateway) {
      throw new ConnectorError(
        "CONNECTOR_LOOKUP_BAD_RESPONSE",
        "The connector lookup said connected but supplied no gateway_base_url.",
        "Check the connector in the Fly.io dashboard, then run the lookup again.",
        { status: 503, retryable: true }
      );
    }
    return { match: match, gatewayBaseUrl: gateway, connector: connector, nextStep: result.next_step || "" };
  }
  if (match === "restricted") {
    const reason = result.connector && result.connector.access_reason
      ? " The policy says: " + result.connector.access_reason
      : "";
    throw new ConnectorError(
      "CONNECTOR_RESTRICTED",
      "The GitHub connector exists, but its access policy denies this Sprite." + reason,
      result.next_step || "Ask an organization admin to review the Sprite access policy for this connector.",
      { status: 503, retryable: false }
    );
  }
  if (match === "available") {
    throw new ConnectorError(
      "CONNECTOR_NOT_CONNECTED",
      "GitHub can be connected in this organization, but no connector is connected yet.",
      result.next_step || "Open the Fly.io dashboard, then Sprites, then Connectors, and connect GitHub.",
      { status: 503, retryable: false }
    );
  }
  throw new ConnectorError(
    "CONNECTOR_NOT_FOUND",
    "No GitHub connector is visible to this Sprite.",
    result.next_step || "Open the Fly.io dashboard, then Sprites, then Connectors, and add GitHub.",
    { status: 503, retryable: false }
  );
}

function validateGatewayUrl(value, allowAnyGateway) {
  let url;
  try {
    url = new URL(value);
  } catch (error) {
    throw new ConnectorError(
      "CONNECTOR_LOOKUP_BAD_RESPONSE",
      "The connector gateway URL is not a valid URL.",
      "Reconnect GitHub in the Sprites dashboard, then run the lookup again.",
      { status: 503, retryable: false }
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConnectorError(
      "CONNECTOR_LOOKUP_BAD_RESPONSE",
      "The connector gateway URL uses an unsupported scheme.",
      "Check the connector in the Fly.io dashboard.",
      { status: 503, retryable: false }
    );
  }
  if (!allowAnyGateway && !ALLOWED_SPRITE_HOSTS.has(url.hostname)) {
    throw new ConnectorError(
      "CONNECTOR_LOOKUP_BAD_RESPONSE",
      "The connector gateway host is not a Sprites gateway host.",
      "Run `sprite-env connectors find github` inside the Sprite and use its gateway_base_url.",
      { status: 503, retryable: false }
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConnectorError(
      "CONNECTOR_LOOKUP_BAD_RESPONSE",
      "The connector gateway URL contains credentials, a query, or a fragment.",
      "Use the gateway_base_url exactly as sprite-env returned it.",
      { status: 503, retryable: false }
    );
  }
  return url.toString().replace(/\/+$/, "");
}

async function resolveGateway(options) {
  const settings = options || {};
  if (typeof settings.gatewayBaseUrl === "string" && settings.gatewayBaseUrl) {
    return {
      match: "connected",
      gatewayBaseUrl: validateGatewayUrl(settings.gatewayBaseUrl, Boolean(settings.allowAnyGateway)),
      connector: null,
      nextStep: "",
      viaOverride: true
    };
  }
  const lookup = settings.lookup || runSpriteEnv;
  const result = await lookup();
  const found = gatewayFromLookup(result);
  return {
    match: found.match,
    gatewayBaseUrl: validateGatewayUrl(found.gatewayBaseUrl, Boolean(settings.allowAnyGateway)),
    connector: found.connector,
    nextStep: found.nextStep || "",
    viaOverride: false
  };
}

function validateIssueRequest(repo, number) {
  const cleanRepo = String(repo || "").trim();
  const cleanNumber = String(number || "").trim();
  const segments = cleanRepo.split("/");
  const safeSegments = segments.length === 2 && segments.every(function (part) {
    return REPO_PATTERN.test(part + "/" + part) && part !== "." && part !== "..";
  });
  if (!REPO_PATTERN.test(cleanRepo) || !safeSegments || cleanRepo.length > 140) {
    throw new ConnectorError(
      "ISSUE_REQUEST_INVALID",
      "Repository must use the owner/name form, for example acme/storefront.",
      "Enter a repository and an issue number, then try again.",
      { status: 400, retryable: false }
    );
  }
  if (!/^[1-9][0-9]{0,9}$/.test(cleanNumber)) {
    throw new ConnectorError(
      "ISSUE_REQUEST_INVALID",
      "Issue number must be a positive whole number.",
      "Enter a repository and an issue number, then try again.",
      { status: 400, retryable: false }
    );
  }
  return { repo: cleanRepo, number: Number(cleanNumber) };
}

function providerErrorForStatus(status) {
  if (status === 401 || status === 403) {
    return new ConnectorError(
      "CONNECTOR_ACCESS_DENIED",
      "The GitHub connector refused this request (" + status + "). The gateway policy or the granted GitHub scopes do not allow reading this issue.",
      "Ask an organization admin to check the connector's access policy and GitHub scopes, or use the local sample instead.",
      { status: 503, retryable: false }
    );
  }
  if (status === 404) {
    return new ConnectorError(
      "ISSUE_NOT_FOUND",
      "GitHub returned 404 for that issue. The repository or issue number may be wrong, or the connected account cannot see it.",
      "Check the repository and issue number, or use the local sample instead.",
      { status: 404, retryable: false }
    );
  }
  if (status === 429) {
    return new ConnectorError(
      "PROVIDER_BUSY",
      "GitHub rate-limited the connector (429).",
      "Wait a moment, then read the issue again.",
      { status: 503, retryable: true }
    );
  }
  if (status >= 500) {
    return new ConnectorError(
      "PROVIDER_UNAVAILABLE",
      "GitHub returned " + status + " through the connector.",
      "Try reading the issue again. If it keeps failing, use the local sample and hand off the connector fault.",
      { status: 503, retryable: true }
    );
  }
  return new ConnectorError(
    "CONNECTOR_BAD_RESPONSE",
    "The connector returned an unexpected status (" + status + ").",
    "Try again. If it repeats, run the connector lookup and check the access policy.",
    { status: 503, retryable: false }
  );
}

/**
 * Read one GitHub issue through the Sprites connector gateway.
 * No Authorization header is sent: the gateway attaches the stored credential.
 * Issue text is data only. It is never executed, evaluated, or inserted as HTML.
 */
async function readGithubIssue(input, options) {
  const settings = options || {};
  const request = validateIssueRequest(input && input.repo, input && input.number);
  const gateway = await resolveGateway(settings);
  const endpoint = gateway.gatewayBaseUrl + "/repos/" + request.repo + "/issues/" + request.number;
  const fetchImpl = settings.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new ConnectorError(
      "FETCH_UNAVAILABLE",
      "This Node runtime has no fetch function, so the connector cannot be called.",
      "Use Node.js 20 or later, then try again.",
      { status: 503, retryable: false }
    );
  }

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "GET",
      headers: { Accept: "application/vnd.github+json", "User-Agent": "afterhours-local/1.0" },
      redirect: "error",
      signal: AbortSignal.timeout(settings.timeoutMs || 8000)
    });
  } catch (error) {
    const timedOut = error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ConnectorError(
      timedOut ? "CONNECTOR_TIMEOUT" : "CONNECTOR_UNREACHABLE",
      timedOut
        ? "The Sprites connector gateway did not answer within eight seconds."
        : "The Sprites connector gateway could not be reached from this machine.",
      "Check that this service is running inside an authorized Sprite and that the connector gateway URL is current, then try again.",
      { status: 503, retryable: true }
    );
  }

  if (!response.ok) {
    throw providerErrorForStatus(response.status);
  }

  let raw;
  try {
    const text = await response.text();
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConnectorError(
      "CONNECTOR_BAD_RESPONSE",
      "The connector answered, but the body was not a JSON issue.",
      "Try again. If it repeats, check that the connector path is allowed and that the gateway forwards the GitHub API.",
      { status: 502, retryable: true }
    );
  }

  let issue;
  try {
    issue = normalizeIssue(raw, { source: "connector", repository: request.repo });
  } catch (error) {
    throw new ConnectorError(
      "CONNECTOR_BAD_RESPONSE",
      "The connector answered with JSON that does not describe an issue: " + error.message,
      "Check the repository and issue number, then try again.",
      { status: 502, retryable: false }
    );
  }
  if (issue.number !== request.number) {
    throw new ConnectorError(
      "CONNECTOR_BAD_RESPONSE",
      "The connector returned issue #" + issue.number + " when #" + request.number + " was requested.",
      "Try again. If it repeats, check the connector gateway.",
      { status: 502, retryable: false }
    );
  }

  return {
    issue: issue,
    gateway: { match: gateway.match, viaOverride: gateway.viaOverride }
  };
}

function statusFromError(error) {
  if (error instanceof ConnectorError) {
    return {
      code: error.code,
      message: error.message,
      nextStep: error.nextStep,
      retryable: error.retryable,
      httpStatus: error.status
    };
  }
  return {
    code: "INTERNAL_ERROR",
    message: "The connector adapter hit an unexpected error.",
    nextStep: "Check the service log, then try again.",
    retryable: true,
    httpStatus: 500
  };
}

module.exports = {
  ConnectorError: ConnectorError,
  DOCS_URL: DOCS_URL,
  readGithubIssue: readGithubIssue,
  resolveGateway: resolveGateway,
  gatewayFromLookup: gatewayFromLookup,
  validateGatewayUrl: validateGatewayUrl,
  validateIssueRequest: validateIssueRequest,
  statusFromError: statusFromError,
  runSpriteEnv: runSpriteEnv
};
