"use strict";

const fs = require("fs");
const path = require("path");
const { normalizeIssue } = require("./issue-format");

const FIXTURE_PATH = path.join(__dirname, "..", "fixtures", "github-issue.json");

/* Reads the checked-in sample. It never contacts GitHub and is always labelled sample. */
function readSampleIssue() {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));
  } catch (error) {
    const wrapped = new Error("The local sample issue could not be read.");
    wrapped.code = "SAMPLE_UNAVAILABLE";
    throw wrapped;
  }
  const repository = raw && raw._fixture && raw._fixture.repository
    ? raw._fixture.repository
    : "acme/storefront";
  return normalizeIssue(raw, { source: "sample", repository: repository });
}

module.exports = { readSampleIssue: readSampleIssue, FIXTURE_PATH: FIXTURE_PATH };
