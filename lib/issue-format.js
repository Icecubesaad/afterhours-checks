"use strict";

const MAX_ISSUE_TEXT = 4000;

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  const withoutControls = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  const limit = maxLength || MAX_ISSUE_TEXT;
  if (withoutControls.length <= limit) return withoutControls;
  return withoutControls.slice(0, limit - 1).trimEnd() + "…";
}

function normalizeIssue(raw, context) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Issue payload is not an object.");
  }
  if (typeof raw.title !== "string" || raw.title.trim() === "") {
    throw new Error("Issue payload has no title.");
  }
  const number = Number(raw.number);
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error("Issue payload has no valid number.");
  }
  const labels = Array.isArray(raw.labels)
    ? raw.labels
        .map(function (label) { return typeof label === "string" ? label : label && label.name; })
        .filter(function (label) { return typeof label === "string" && label.length > 0; })
        .slice(0, 12)
        .map(function (label) { return cleanText(label, 60); })
    : [];

  const source = context && context.source === "connector" ? "connector" : "sample";
  return {
    source: source,
    repository: context && context.repository ? context.repository : "acme/storefront",
    number: number,
    title: cleanText(raw.title, 240),
    state: typeof raw.state === "string" ? cleanText(raw.state, 30) : "open",
    author: raw.user && typeof raw.user.login === "string" ? cleanText(raw.user.login, 80) : "unknown",
    labels: labels,
    body: cleanText(typeof raw.body === "string" ? raw.body : "", MAX_ISSUE_TEXT),
    url: source === "connector" && typeof raw.html_url === "string" && /^https:\/\/github\.com\//.test(raw.html_url)
      ? raw.html_url
      : null,
    fetchedAt: new Date().toISOString()
  };
}

module.exports = { cleanText: cleanText, normalizeIssue: normalizeIssue, MAX_ISSUE_TEXT: MAX_ISSUE_TEXT };
