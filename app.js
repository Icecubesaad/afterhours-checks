/* Afterhours browser application. All state stays in this browser and, when
 * available, in the local Node checkpoint service. No remote code is executed.
 */
(function () {
  "use strict";

  const E = window.AfterhoursEngine;
  const F = window.AfterhoursFixtures;
  const STORAGE_KEY = "afterhours.notebook.v1";
  const WORKSPACE_ID = "local-notebook";
  const MARKER_IDS = ["intake", "attempt-1", "attempt-2", "sleep", "wake", "corrected"];
  const CASE_IDS = E.CASES.map(function (item) { return item.id; });
  const DEFAULT_SEEDS = {
    "checkout-rounding": "16",
    "expiry-boundary": "2026",
    "empty-basket": "3"
  };
  const CONNECTOR_DOCS = "https://docs.fly.io/sprites/sprites-2/connectors";

  const timelineEl = document.getElementById("timeline");
  const queueEl = document.getElementById("queueList");
  const reportContentEl = document.getElementById("reportContent");
  const syncStatusEl = document.getElementById("syncStatus");
  const politeEl = document.getElementById("politeStatus");
  const assertiveEl = document.getElementById("assertiveStatus");
  const reportEl = document.getElementById("report");

  let startupNotice = "";
  let state = loadState();
  const ui = {
    busy: false,
    runningCaseId: null,
    runToken: 0,
    readingIssue: false,
    connector: null,
    connectorChecked: false,
    sourcePanelOpen: false,
    issueMessage: null,
    copyStatus: "",
    exportStatus: "",
    saveWarning: "",
    serverMode: false,
    serviceChecked: false,
    sweeping: false,
    robustnessNotice: '',
    focusAfterRender: null
  };

  /* ---------- State and storage ---------- */

  function freshState() {
    return {
      version: 1,
      selectedCaseId: "checkout-rounding",
      seedInputs: Object.assign({}, DEFAULT_SEEDS),
      seedErrors: {},
      records: {},
      issueOverrides: {},
      selectedMarkers: {}
    };
  }

  function isObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function validIssue(issue) {
    return isObject(issue) &&
      typeof issue.title === "string" &&
      typeof issue.repository === "string" &&
      Number.isInteger(issue.number) &&
      (issue.source === "sample" || issue.source === "connector");
  }

  function validRun(run) {
    return isObject(run) &&
      (run.variant === "buggy" || run.variant === "fixed") &&
      typeof run.passed === "boolean" &&
      Array.isArray(run.assertions) &&
      run.assertions.length > 0 &&
      run.assertions.every(function (a) {
        return isObject(a) && "expected" in a && "received" in a && typeof a.passed === "boolean";
      });
  }

  function validRecord(record, caseId) {
    return isObject(record) &&
      record.caseId === caseId &&
      Number.isInteger(record.seed) &&
      ["attempted", "sleeping", "complete"].includes(record.stage) &&
      isObject(record.runs) &&
      Array.isArray(record.runs.original) &&
      record.runs.original.length > 0 &&
      record.runs.original.length <= 2 &&
      record.runs.original.every(validRun) &&
      (record.runs.corrected === null || validRun(record.runs.corrected)) &&
      typeof record.checkpointId === "string" &&
      Array.isArray(record.events) &&
      validIssue(record.issue);
  }

  function loadState() {
    const base = freshState();
    let parsed;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return base;
      parsed = JSON.parse(raw);
    } catch (error) {
      startupNotice = "The saved notebook could not be read. A new notebook was opened; no files outside this browser changed.";
      return base;
    }
    if (!isObject(parsed) || parsed.version !== 1) {
      startupNotice = "The saved notebook used an unknown format. A new notebook was opened; no files outside this browser changed.";
      return base;
    }
    if (CASE_IDS.includes(parsed.selectedCaseId)) base.selectedCaseId = parsed.selectedCaseId;
    if (isObject(parsed.seedInputs)) {
      CASE_IDS.forEach(function (id) {
        if (typeof parsed.seedInputs[id] === "string") base.seedInputs[id] = parsed.seedInputs[id];
      });
    }
    if (isObject(parsed.records)) {
      CASE_IDS.forEach(function (id) {
        const record = parsed.records[id];
        if (validRecord(record, id)) base.records[id] = record;
      });
    }
    if (isObject(parsed.issueOverrides)) {
      CASE_IDS.forEach(function (id) {
        if (validIssue(parsed.issueOverrides[id])) base.issueOverrides[id] = parsed.issueOverrides[id];
      });
    }
    if (isObject(parsed.selectedMarkers)) {
      CASE_IDS.forEach(function (id) {
        if (MARKER_IDS.includes(parsed.selectedMarkers[id])) base.selectedMarkers[id] = parsed.selectedMarkers[id];
      });
    }
    return base;
  }

  function saveState() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        selectedCaseId: state.selectedCaseId,
        seedInputs: state.seedInputs,
        records: state.records,
        issueOverrides: state.issueOverrides,
        selectedMarkers: state.selectedMarkers
      }));
      return true;
    } catch (error) {
      ui.saveWarning = "This browser refused to save the notebook. Check whether storage is full or blocked.";
      updateSyncStatus();
      return false;
    }
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function currentCase() {
    return E.getCase(state.selectedCaseId);
  }

  function issueForCase(caseId) {
    return state.issueOverrides[caseId] || F.forCase(caseId);
  }

  function recordForCase(caseId) {
    return state.records[caseId] || null;
  }

  function selectedMarkerFor(caseId, record) {
    const wanted = state.selectedMarkers[caseId] || "intake";
    return MARKER_IDS.includes(wanted) ? wanted : "intake";
  }

  /* ---------- Small utilities ---------- */

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function localTime(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "time unavailable";
    return pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds());
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function delay(ms) {
    return new Promise(function (resolve) { window.setTimeout(resolve, ms); });
  }

  function announce(text, urgent) {
    const target = urgent ? assertiveEl : politeEl;
    target.textContent = "";
    window.setTimeout(function () { target.textContent = text; }, 20);
  }

  function issueValue(a) {
    return E.displayValue(a.expected, a.display);
  }

  function receivedValue(a) {
    return E.displayValue(a.received, a.display);
  }

  function describeRun(run) {
    const a = run.assertions[0];
    return (run.passed ? "Passed. " : "Failed. ") +
      "Expected " + issueValue(a) + ", received " + receivedValue(a) + ". " +
      "Seed " + run.seed + ". Measured " + E.formatDuration(run.durationMs) + ".";
  }

  function stageLabel(record) {
    if (!record) return "No run yet";
    if (record.stage === "attempted") return "Stopped after original run " + record.runs.original.length;
    if (record.stage === "sleeping") return "Parked at checkpoint";
    return "Complete";
  }

  function queueStatus(record) {
    if (!record) return { text: "Not run", className: "" };
    if (record.stage === "attempted") return { text: "Stopped. " + record.runs.original.length + " of 2 saved", className: "is-failed" };
    if (record.stage === "sleeping") return { text: "Parked. Resume pending", className: "" };
    const originalFailed = record.runs.original.some(function (run) { return !run.passed; });
    const correctedPassed = record.runs.corrected && record.runs.corrected.passed;
    if (originalFailed && correctedPassed) return { text: "Patch ready. Not applied", className: "is-fixed" };
    if (originalFailed && !correctedPassed) return { text: "Corrected run failed", className: "is-failed" };
    return { text: "Passed. No patch", className: "is-fixed" };
  }

  function sourceShort(issue) {
    return issue && issue.source === "connector" ? "GitHub connector" : "Local sample";
  }

  /* ---------- Checkpointing ---------- */

  function addEvent(record, kind, text) {
    record.events.push({ at: nowIso(), kind: kind, text: text });
  }

  async function checkpointRecord(record) {
    record.revision = (record.revision || 0) + 1;
    record.updatedAt = nowIso();
    state.records[record.caseId] = record;
    saveState();
    if (!ui.serverMode) {
      updateSyncStatus();
      return;
    }
    try {
      const response = await window.fetch("/api/checkpoints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: WORKSPACE_ID,
          checkpoint: {
            id: record.checkpointId,
            revision: record.revision,
            updatedAt: record.updatedAt,
            record: record
          }
        })
      });
      let payload = null;
      try { payload = await response.json(); } catch (error) { payload = null; }
      if (!response.ok || !payload || !payload.ok) {
        throw new Error(payload && payload.error ? payload.error.message : "The checkpoint service answered " + response.status + ".");
      }
      ui.saveWarning = "";
    } catch (error) {
      ui.saveWarning = "Saved in this browser. The local checkpoint file did not accept the last write.";
    }
    updateSyncStatus();
  }

  function updateSyncStatus() {
    if (ui.saveWarning) {
      syncStatusEl.textContent = ui.saveWarning;
      syncStatusEl.classList.add("is-error");
      return;
    }
    syncStatusEl.classList.remove("is-error");
    if (!ui.serviceChecked) {
      syncStatusEl.textContent = "Opening the notebook…";
    } else if (ui.serverMode) {
      syncStatusEl.textContent = "Saved in this browser and the local checkpoint file.";
    } else {
      syncStatusEl.textContent = "Saved in this browser. Offline notebook.";
    }
  }

  function offlineConnectorState() {
    return {
      available: false,
      code: "OFFLINE_NOTEBOOK",
      message: "This page is open without the local Node service, so the GitHub connector cannot be called from here.",
      nextStep: "Load the local sample issue below. To read GitHub, run server.js inside an authorized Sprite and open the page from that service.",
      docsUrl: CONNECTOR_DOCS
    };
  }

  async function refreshConnectorStatus(options) {
    const quiet = options && options.quiet;
    if (!/^https?:$/.test(window.location.protocol)) {
      ui.serviceChecked = true;
      ui.connectorChecked = true;
      ui.serverMode = false;
      ui.connector = offlineConnectorState();
      updateSyncStatus();
      return;
    }
    try {
      const response = await window.fetch("/api/integration/status", { cache: "no-store" });
      if (!response.ok) throw new Error("status " + response.status);
      const payload = await response.json();
      if (!payload || !payload.ok || !payload.connector) throw new Error("bad status payload");
      ui.connector = payload.connector;
      ui.connectorChecked = true;
      ui.serverMode = true;
      ui.serviceChecked = true;
    } catch (error) {
      if (!quiet) {
        ui.connector = {
          available: false,
          code: "SERVICE_UNREACHABLE",
          message: "The local checkpoint service did not answer the connector status check.",
          nextStep: "Start server.js on this machine or in the Sprite, then check the connector again.",
          docsUrl: CONNECTOR_DOCS
        };
      }
      ui.connectorChecked = true;
      ui.serviceChecked = true;
      updateSyncStatus();
    }
  }

  async function hydrateFromService() {
    if (!ui.serverMode) return;
    try {
      const response = await window.fetch("/api/checkpoints/latest?workspaceId=" + encodeURIComponent(WORKSPACE_ID), { cache: "no-store" });
      if (!response.ok) return;
      const payload = await response.json();
      if (!payload || !payload.ok || !payload.checkpoint) return;
      const checkpoint = payload.checkpoint;
      if (!isObject(checkpoint) || !isObject(checkpoint.record)) return;
      const record = checkpoint.record;
      if (!CASE_IDS.includes(record.caseId) || !validRecord(record, record.caseId)) return;
      const local = state.records[record.caseId];
      const remoteTime = new Date(record.updatedAt || checkpoint.updatedAt || 0).getTime();
      const localTimeMs = local ? new Date(local.updatedAt || 0).getTime() : -1;
      if (remoteTime > localTimeMs) {
        state.records[record.caseId] = record;
        if (!state.selectedMarkers[record.caseId]) {
          state.selectedMarkers[record.caseId] = firstEvidenceMarker(record);
        }
        saveState();
        ui.focusAfterRender = null;
        renderAll();
        announce("Restored the latest checkpoint from the local checkpoint file.", false);
      }
    } catch (error) {
      /* A missing checkpoint is an ordinary first run. The browser copy still works. */
    }
  }

  async function initService() {
    if (!/^https?:$/.test(window.location.protocol)) {
      ui.serviceChecked = true;
      ui.connectorChecked = true;
      ui.serverMode = false;
      ui.connector = offlineConnectorState();
      updateSyncStatus();
      return;
    }
    try {
      const response = await window.fetch("/api/health", { cache: "no-store" });
      if (!response.ok) throw new Error("health " + response.status);
      ui.serverMode = true;
    } catch (error) {
      ui.serverMode = false;
    }
    ui.serviceChecked = true;
    if (ui.serverMode) await refreshConnectorStatus({ quiet: true });
    else ui.connector = { available: false, code: "SERVICE_UNREACHABLE", message: "The local checkpoint service did not answer.", nextStep: "Start server.js or keep working in this browser. The notebook still saves locally.", docsUrl: CONNECTOR_DOCS };
    updateSyncStatus();
    if (ui.sourcePanelOpen) renderReport();
    await hydrateFromService();
  }

  /* ---------- Run flow ---------- */

  function firstEvidenceMarker(record) {
    const first = record.runs.original[0];
    if (first && !first.passed) return "attempt-1";
    return record.stage === "complete" ? "corrected" : "attempt-1";
  }

  function newRecord(caseId, seed) {
    const issue = clone(issueForCase(caseId));
    return {
      caseId: caseId,
      seed: seed,
      stage: "attempted",
      runs: { original: [], corrected: null },
      checkpointId: E.newCheckpointId(),
      revision: 0,
      events: [],
      issue: issue,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      resumedAt: null
    };
  }

  async function startNewCheck() {
    if (ui.busy) return;
    const caseId = state.selectedCaseId;
    const parsed = E.parseSeed(state.seedInputs[caseId]);
    if (!parsed.ok) {
      state.seedErrors[caseId] = parsed.error;
      ui.focusAfterRender = "#seedInput";
      renderReport();
      announce(parsed.error, true);
      return;
    }
    delete state.seedErrors[caseId];

    const record = newRecord(caseId, parsed.seed);
    state.records[caseId] = record;
    state.selectedMarkers[caseId] = "attempt-1";
    addEvent(record, "Check assigned", "Seed " + parsed.seed + " selected. " + sourceShort(record.issue) + " issue in context.");

    const token = ++ui.runToken;
    ui.busy = true;
    ui.runningCaseId = caseId;
    ui.copyStatus = "";
    ui.exportStatus = "";
    ui.robustnessNotice = "";
    ui.focusAfterRender = "#primaryAction";
    renderAll();
    announce("Check started. Running the original function.");

    await delay(260);
    if (token !== ui.runToken) return;

    const first = E.runCheck(caseId, "buggy", parsed.seed);
    if (!first.ok) {
      ui.busy = false;
      ui.runningCaseId = null;
      delete state.records[caseId];
      saveState();
      renderAll();
      announce(first.error, true);
      return;
    }
    record.runs.original.push(first);
    addEvent(record, "Original run 1", describeRun(first));
    record.stage = "attempted";
    await checkpointRecord(record);
    ui.focusAfterRender = "#primaryAction";
    renderAll();
    announce((first.passed ? "Original run 1 passed. " : "Original run 1 failed. ") + "Running the same seed a second time.");

    await delay(760);
    if (token !== ui.runToken) return;

    const second = E.runCheck(caseId, "buggy", parsed.seed);
    if (!second.ok) {
      ui.busy = false;
      ui.runningCaseId = null;
      renderAll();
      announce(second.error, true);
      return;
    }
    record.runs.original.push(second);
    addEvent(record, "Original run 2", describeRun(second));
    addEvent(record, "Checkpoint saved", "Parked after two original runs with the same seed. The corrected function has not run.");
    record.stage = "sleeping";
    await checkpointRecord(record);

    ui.busy = false;
    ui.runningCaseId = null;
    ui.focusAfterRender = "#primaryAction";
    state.selectedMarkers[caseId] = "attempt-2";
    renderAll();
    announce("Both original runs are saved at a checkpoint. Resume the check to run the corrected function.");
  }

  async function interruptCheck() {
    batch=false;
    if (!ui.busy) return;
    const caseId = ui.runningCaseId;
    ui.runToken += 1;
    ui.busy = false;
    ui.runningCaseId = null;
    const record = recordForCase(caseId);
    if (record && record.runs.original.length === 0) {
      delete state.records[caseId];
      saveState();
      announce("Stopped before an original run finished. No checkpoint was saved.", true);
    } else if (record) {
      const before = record.stage;
      if (before === "attempted") {
        addEvent(record, "Check stopped", "Stopped by the user after " + record.runs.original.length + " original run" + (record.runs.original.length === 1 ? "" : "s") + ". Checkpoint kept.");
      } else {
        addEvent(record, "Resume stopped", "Stopped by the user before the corrected run finished. The parked checkpoint is kept.");
        record.stage = "sleeping";
      }
      await checkpointRecord(record);
      announce("Check stopped. The saved checkpoint is kept for the next resume.", true);
    }
    ui.focusAfterRender = "#primaryAction";
    renderAll();
  }

  async function resumeCheck() {
    if (ui.busy) return;
    const caseId = state.selectedCaseId;
    const record = recordForCase(caseId);
    if (!record) return;
    const parsed = E.parseSeed(record.seed);
    if (!parsed.ok) return;

    const token = ++ui.runToken;
    ui.busy = true;
    ui.runningCaseId = caseId;
    ui.focusAfterRender = "#primaryAction";
    ui.copyStatus = "";
    ui.exportStatus = "";

    if (record.stage === "attempted") {
      addEvent(record, "Check continued", "Continued from checkpoint " + record.checkpointId + " with " + record.runs.original.length + " original run saved.");
      if (record.runs.original.length < 2) state.selectedMarkers[caseId] = "attempt-2";
      renderAll();
      announce("Continuing from the checkpoint. Running the second original pass.");
      await delay(320);
      if (token !== ui.runToken) return;
      if (record.runs.original.length < 2) {
        const second = E.runCheck(caseId, "buggy", parsed.seed);
        if (!second.ok) {
          ui.busy = false;
          ui.runningCaseId = null;
          renderAll();
          announce(second.error, true);
          return;
        }
        record.runs.original.push(second);
        addEvent(record, "Original run 2", describeRun(second));
      }
      addEvent(record, "Checkpoint saved", "Parked after two original runs with the same seed. The corrected function has not run.");
      record.stage = "sleeping";
      await checkpointRecord(record);
      ui.busy = false;
      ui.runningCaseId = null;
      state.selectedMarkers[caseId] = "attempt-2";
      ui.focusAfterRender = "#primaryAction";
      renderAll();
      announce("The second original run is saved. Resume again to test the corrected function.");
      return;
    }

    if (record.stage !== "sleeping") return;

    record.resumedAt = nowIso();
    addEvent(record, "Check resumed", "Woke checkpoint " + record.checkpointId + " and kept both original runs for comparison.");
    state.selectedMarkers[caseId] = "wake";
    renderAll();
    announce("Check resumed. Running the corrected function with the same seed.");
    await delay(340);
    if (token !== ui.runToken) return;

    const corrected = E.runCheck(caseId, "fixed", parsed.seed);
    if (!corrected.ok) {
      ui.busy = false;
      ui.runningCaseId = null;
      renderAll();
      announce(corrected.error, true);
      return;
    }
    record.runs.corrected = corrected;
    addEvent(record, "Corrected run", describeRun(corrected));
    const originalFailed = record.runs.original.some(function (run) { return !run.passed; });
    addEvent(record, "Check complete", corrected.passed
      ? (originalFailed ? "Original failed and corrected passed. A patch is ready to review." : "Original passed and corrected passed. No patch is needed.")
      : "The corrected function still failed. Review the evidence before changing code.");
    record.stage = "complete";
    await checkpointRecord(record);

    ui.busy = false;
    ui.runningCaseId = null;
    state.selectedMarkers[caseId] = "corrected";
    ui.focusAfterRender = "#primaryAction";
    renderAll();
    const outcome = corrected.passed
      ? (originalFailed ? "Corrected run passed. The original failure is saved for comparison." : "Both original runs passed. No patch was proposed.")
      : "Corrected run still failed. Review the evidence before changing code.";
    announce(outcome);
  }

  function runAgain() {
    if (ui.busy) return;
    startNewCheck();
  }

  /* ---------- Handoff, patch copy ---------- */

  function exportHandoff() {
    const caseId = state.selectedCaseId;
    const record = recordForCase(caseId);
    if (!record || record.stage !== "complete") {
      announce("Finish the check before exporting a handoff.", true);
      return;
    }
    const definition = E.getCase(caseId);
    const markdown = E.handoffMarkdown(record, record.issue || issueForCase(caseId));
    const filename = "afterhours-" + caseId + "-seed" + record.seed + ".md";
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    ui.exportStatus = "Handoff saved as " + filename + ". Nothing was uploaded.";
    updateActionStatus();
    announce("Handoff downloaded as " + filename + ".");
  }

  async function copyPatch() {
    const caseId = state.selectedCaseId;
    const record = recordForCase(caseId);
    if (!record || record.stage !== "complete") return;
    const originalFailed = record.runs.original.some(function (run) { return !run.passed; });
    const patch = E.buildPatch(caseId, !originalFailed);
    if (!patch) return;
    try {
      const copied = await writeClipboard(patch);
      if (!copied) throw new Error("clipboard unavailable");
      ui.copyStatus = "Copied the patch. Nothing was applied or sent.";
    } catch (error) {
      ui.copyStatus = "Copy was blocked by this browser. Select the patch text above and copy it manually.";
    }
    updateActionStatus();
  }

  async function writeClipboard(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (error) {
        /* fall through to the selection fallback */
      }
    }
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (error) { ok = false; }
    area.remove();
    return ok;
  }

  function updateActionStatus() {
    const copyEl = document.getElementById("copyStatus");
    if (copyEl) copyEl.textContent = ui.copyStatus;
    const exportEl = document.getElementById("exportStatus");
    if (exportEl) exportEl.textContent = ui.exportStatus;
  }

  /* ---------- Issue integration ---------- */

  function offlineError(message, nextStep) {
    return { code: "SERVICE_UNREACHABLE", message: message, nextStep: nextStep, retryable: true };
  }

  async function readGithubIssue() {
    if (ui.readingIssue) return;
    const repo = String(ui.issueForm.repo || "").trim();
    const number = String(ui.issueForm.number || "").trim();
    ui.issueMessage = null;
    ui.readingIssue = true;
    ui.focusAfterRender = null;
    renderReport();
    announce("Reading the GitHub issue through the Sprites connector.");

    let errorPayload = null;
    let issue = null;
    try {
      if (!/^https?:$/.test(window.location.protocol)) {
        errorPayload = offlineError("This page is open as a local file, so the connector service cannot be reached.", "Load the local sample issue, or open the page from server.js inside an authorized Sprite.");
      } else {
        const response = await window.fetch("/api/connector/github/issue?repo=" + encodeURIComponent(repo) + "&number=" + encodeURIComponent(number), { cache: "no-store" });
        let payload = null;
        try { payload = await response.json(); } catch (error) { payload = null; }
        if (!response.ok || !payload || !payload.ok) {
          const info = payload && payload.error ? payload.error : {};
          errorPayload = {
            code: info.code || "CONNECTOR_BAD_RESPONSE",
            message: info.message || "The connector service answered " + response.status + " without a readable error.",
            nextStep: info.nextStep || "Try again. If it repeats, use the local sample and check the connector policy.",
            retryable: info.retryable !== false
          };
        } else if (!validIssue(payload.issue)) {
          errorPayload = {
            code: "CONNECTOR_BAD_RESPONSE",
            message: "The connector answered with JSON that does not describe an issue.",
            nextStep: "Try again. If it repeats, check the connector gateway and access policy.",
            retryable: true
          };
        } else {
          issue = payload.issue;
        }
      }
    } catch (error) {
      errorPayload = offlineError("The local checkpoint service did not answer, so the GitHub connector could not be called.", "Start server.js inside an authorized Sprite and open the page from it, then retry. The local sample still works offline.");
    }

    ui.readingIssue = false;
    if (issue) {
      await applyIssue(issue, "Issue context replaced from the GitHub connector: " + issue.repository + "#" + issue.number + ".");
      ui.issueMessage = {
        type: "success",
        title: "GitHub issue loaded as context.",
        message: issue.repository + "#" + issue.number + " · " + issue.title,
        nextStep: "The local case, seed, and tests did not change. Run the check if you want this issue included in a fresh handoff."
      };
      ui.focusAfterRender = "#issueMessage";
      renderAll();
      announce("GitHub issue " + issue.repository + " number " + issue.number + " loaded as context. Tests remain local.");
    } else {
      ui.issueMessage = {
        type: "error",
        code: errorPayload.code,
        title: "The GitHub issue was not loaded.",
        message: errorPayload.message,
        nextStep: errorPayload.nextStep,
        retryable: errorPayload.retryable
      };
      ui.focusAfterRender = errorPayload.retryable ? "#retryIssue" : "#issueMessage";
      renderAll();
      announce("The GitHub issue was not loaded. " + errorPayload.message, true);
    }
  }

  async function loadSampleIssue() {
    const caseId = state.selectedCaseId;
    const issue = F.forCase(caseId);
    await applyIssue(issue, "Issue context set to the local sample " + issue.repository + "#" + issue.number + ".");
    ui.issueMessage = {
      type: "success",
      title: "Local sample issue loaded.",
      message: issue.repository + "#" + issue.number + " · " + issue.title,
      nextStep: "This is checked-in sample data, not a GitHub record. The local tests did not change."
    };
    ui.focusAfterRender = "#issueMessage";
    renderAll();
    announce("Local sample issue loaded for this case.");
  }

  async function applyIssue(issue, eventText) {
    const caseId = state.selectedCaseId;
    state.issueOverrides[caseId] = clone(issue);
    const record = recordForCase(caseId);
    if (record) {
      record.issue = clone(issue);
      addEvent(record, "Issue context", eventText);
      await checkpointRecord(record);
    } else {
      saveState();
    }
  }

  /* ---------- Rendering: timeline and queue ---------- */

  function stateWord(markerState) {
    if (markerState === "failed") return "Failed";
    if (markerState === "passed") return "Passed";
    if (markerState === "done") return "Recorded";
    return "Planned";
  }

  function renderTimeline() {
    const definition = currentCase();
    const record = recordForCase(state.selectedCaseId);
    const issue = record ? record.issue : issueForCase(state.selectedCaseId);
    const markers = E.timelineMarkers(definition, record, issue);
    const selected = selectedMarkerFor(state.selectedCaseId, record);
    timelineEl.innerHTML = markers.map(function (marker) {
      const isSelected = marker.id === selected;
      const glyph = marker.state === "failed" ? "!" : marker.state === "passed" ? "✓" : marker.state === "done" ? "•" : "";
      return '<button class="marker state-' + esc(marker.state) + (isSelected ? " is-selected" : "") + '" type="button" data-marker="' + esc(marker.id) + '"' +
        ' aria-pressed="' + (isSelected ? "true" : "false") + '"' +
        ' aria-label="' + esc(marker.title + ". " + marker.clock + " plan clock. " + stateWord(marker.state) + ". " + marker.body) + '">' +
        '<span class="marker-rail"><span class="marker-dot" aria-hidden="true">' + glyph + '</span></span>' +
        '<span class="marker-clock">' + esc(marker.clock) + '</span>' +
        '<span class="marker-title">' + esc(marker.title) + '</span>' +
        '<span class="marker-body">' + esc(marker.body) + '</span>' +
        '</button>';
    }).join("");
  }

  function renderQueue() {
    const busy = ui.busy;
    queueEl.innerHTML = E.CASES.map(function (definition) {
      const record = recordForCase(definition.id);
      const isCurrent = definition.id === state.selectedCaseId;
      const status = queueStatus(record);
      return '<button class="case-button" type="button" data-case="' + esc(definition.id) + '" aria-current="' + (isCurrent ? "true" : "false") + '"' + (busy ? " disabled" : "") + '>' +
        '<span class="case-name">' + esc(definition.title) + '</span>' +
        '<span class="case-meta">' + esc(definition.issueRef) + '</span>' +
        '<span class="case-status ' + esc(status.className) + '">' + esc(status.text) + '</span>' +
        '</button>';
    }).join("");
  }

  /* ---------- Rendering: report ---------- */

  function codeLines(lines) {
    return esc(lines.join("\n"));
  }

  function issueParagraphs(text) {
    return String(text || "").split(/\n{2,}/).filter(function (part) { return part.trim(); }).map(function (part) {
      return "<p>" + esc(part).replace(/\n/g, "<br>") + "</p>";
    }).join("");
  }

  function evidenceBlock(definition, record, markerId, evidence) {
    return '<div class="evidence ' + esc(evidence.className || "") + '">' +
      '<p class="evidence-kicker">' + esc(evidence.kicker) + '</p>' +
      '<h3>' + esc(evidence.title) + '</h3>' +
      evidence.bodyHtml +
      '</div>';
  }

  function compareHtml(assertion, passed) {
    return '<div class="compare-grid">' +
      '<div class="compare-cell"><span class="compare-label">Expected</span><span class="compare-value">' + esc(issueValue(assertion)) + '</span><span class="compare-note">' + esc(assertion.input) + '</span></div>' +
      '<div class="compare-cell ' + (passed ? "is-good" : "is-bad") + '"><span class="compare-label">Received</span><span class="compare-value">' + esc(receivedValue(assertion)) + '</span><span class="compare-note">' + (passed ? "Matches the expected value" : "Differs from the expected value") + '</span></div>' +
      '</div>';
  }

  function buildEvidence(definition, record, markerId, issue) {
    if (!record) {
      if (markerId === "intake") {
        return {
          className: "is-idle",
          kicker: "Selected step · " + stateWord("planned"),
          title: "Nothing has run yet.",
          bodyHtml: '<p class="evidence-sub">Run the check to record the issue, two original runs with one seed, and a checkpoint. The report, ruler, and patch will fill from that run.</p>' +
            '<p class="run-meta">Issue in context: ' + esc(sourceShort(issue)) + ' · ' + esc(issue.repository + "#" + issue.number) + '</p>'
        };
      }
      return {
        className: "is-idle",
        kicker: "Selected step · " + stateWord("planned"),
        title: "This step has not run yet.",
        bodyHtml: '<p class="evidence-sub">Start the check to add evidence here. The clock labels on the ruler are a plan; the run will record measured durations separately.</p>'
      };
    }

    const markers = E.timelineMarkers(definition, record, issue);
    const marker = markers.find(function (item) { return item.id === markerId; }) || markers[0];

    if (markerId === "intake") {
      return {
        className: "",
        kicker: "Issue read · " + sourceShort(issue),
        title: issue.title,
        bodyHtml: '<p class="evidence-sub"><strong>Kept as context only.</strong> The test runs the local case below. Issue text is never treated as code or instructions.</p>' +
          '<div class="issue-body">' + issueParagraphs(issue.body) + '</div>' +
          '<p class="issue-meta">' + esc(sourceShort(issue) + " · " + issue.repository + "#" + issue.number + " · reporter " + issue.author) + (issue.labels && issue.labels.length ? " · labels: " + esc(issue.labels.join(", ")) : "") + '</p>'
      };
    }

    if (markerId === "attempt-1" || markerId === "attempt-2") {
      const index = markerId === "attempt-1" ? 0 : 1;
      const run = record.runs.original[index];
      if (!run) {
        return {
          className: "is-idle",
          kicker: "Original function · run " + (index + 1) + " · Planned",
          title: "The second original run has not happened yet.",
          bodyHtml: '<p class="evidence-sub">Continue the check from the saved checkpoint. It runs the original function again with seed ' + esc(record.seed) + ' and saves the result before parking.</p>'
        };
      }
      const a = run.assertions[0];
      return {
        className: run.passed ? "" : "is-failed",
        kicker: "Original function · run " + (index + 1) + " · " + (run.passed ? "Passed" : "Failed"),
        title: receivedValue(a) + " received. " + issueValue(a) + " expected.",
        bodyHtml: compareHtml(a, run.passed) +
          '<p class="evidence-line"><strong>' + esc(a.name) + '.</strong> Input: <code>' + esc(a.input) + '</code></p>' +
          '<p class="run-meta">Seed ' + esc(run.seed) + '. Measured ' + esc(E.formatDuration(run.durationMs)) + ' on this device at ' + esc(localTime(run.ranAt)) + '.</p>'
      };
    }

    if (markerId === "sleep") {
      if (!record.checkpointId) {
        return {
          className: "is-idle",
          kicker: "Checkpoint saved · Planned",
          title: "No checkpoint has been saved yet.",
          bodyHtml: '<p class="evidence-sub">After both original runs finish, the check writes a checkpoint with the seed, the results, the issue snapshot, and this log.</p>'
        };
      }
      return {
        className: "",
        kicker: "Checkpoint saved · " + (record.stage === "sleeping" ? "Parked" : "Recorded"),
        title: "Saved after " + record.runs.original.length + " original run" + (record.runs.original.length === 1 ? "" : "s") + ".",
        bodyHtml: '<p class="evidence-sub">The checkpoint keeps both original results and the seed for comparison. Reload this page at any point, then resume to run the corrected function.</p>' +
          '<p class="evidence-line"><code>' + esc(record.checkpointId) + '</code></p>' +
          '<p class="run-meta">Revision ' + esc(record.revision) + '. Last written ' + esc(localTime(record.updatedAt)) + ' on this device. ' + (ui.serverMode ? "Also appended to the local JSONL file." : "Stored in this browser while offline.") + '</p>'
      };
    }

    if (markerId === "wake") {
      if (!record.resumedAt) {
        return {
          className: "is-idle",
          kicker: "Check resumed · " + (record.stage === "attempted" ? "Waiting" : "Planned"),
          title: "This checkpoint has not been resumed yet.",
          bodyHtml: '<p class="evidence-sub">' + (record.stage === "attempted" ? "Continue to finish the second original pass. The check will then park at its checkpoint until you resume." : "Resume the check to wake the parked run and test the corrected function. The original results stay untouched.") + '</p>'
        };
      }
      return {
        className: "",
        kicker: "Check resumed · Recorded",
        title: "The parked run was picked up again.",
        bodyHtml: '<p class="evidence-sub">The saved seed and both original results were restored before running the corrected function. This is what lets the report compare the two functions without losing the failing run.</p>' +
          '<p class="run-meta">Resumed at ' + esc(localTime(record.resumedAt)) + ' on this device. Checkpoint <code>' + esc(record.checkpointId) + '</code>.</p>'
      };
    }

    if (markerId === "corrected") {
      const run = record.runs.corrected;
      if (!run) {
        return {
          className: "is-idle",
          kicker: "Corrected function · Planned",
          title: "The corrected function has not run yet.",
          bodyHtml: '<p class="evidence-sub">Resume the check to run the corrected local function with the same seed and compare its result with the two original runs.</p>'
        };
      }
      const a = run.assertions[0];
      return {
        className: run.passed ? "" : "is-failed",
        kicker: "Corrected function · after resume · " + (run.passed ? "Passed" : "Failed"),
        title: receivedValue(a) + " received. " + issueValue(a) + " expected.",
        bodyHtml: compareHtml(a, run.passed) +
          '<p class="evidence-line"><strong>' + esc(a.name) + '.</strong> Input: <code>' + esc(a.input) + '</code></p>' +
          '<p class="run-meta">Seed ' + esc(run.seed) + '. Measured ' + esc(E.formatDuration(run.durationMs)) + ' on this device at ' + esc(localTime(run.ranAt)) + '.</p>'
      };
    }

    return { className: "is-idle", kicker: "Selected step", title: marker.title, bodyHtml: '<p class="evidence-sub">' + esc(marker.body) + '</p>' };
  }

  function patchSection(definition, record) {
    if (!record) {
      return '<section class="section" aria-labelledby="patchHeading">' +
        '<div class="section-head"><h3 id="patchHeading">Minimal patch</h3><p class="section-note">Shown only after a reproduced failure and a corrected run.</p></div>' +
        '<p class="patch-empty"><strong>No patch yet.</strong>Run the check, resume it, and the proposed local change will appear here as a line-level diff.</p>' +
        '</section>';
    }
    const originalFailed = record.runs.original.some(function (run) { return !run.passed; });
    const patch = record.stage === "complete" ? E.buildPatch(record.caseId, !originalFailed) : "";
    let inner;
    if (record.stage !== "complete") {
      inner = '<p class="patch-empty"><strong>Patch held until the corrected run.</strong>The original results are saved. Resume the check to generate the proposed diff for <code>' + esc(definition.file) + '</code>.</p>';
    } else if (!patch) {
      inner = '<p class="patch-empty"><strong>No patch proposed.</strong>The original function passed this seeded case. Leave the code alone and close the check, or ask for a failing seed.</p>';
    } else {
      const lines = patch.split("\n").map(function (line) {
        let cls = "patch-context";
        if (line.startsWith("+++") || line.startsWith("---")) cls = "patch-context";
        else if (line.startsWith("+")) cls = "patch-add";
        else if (line.startsWith("-")) cls = "patch-del";
        else if (line.startsWith("@@")) cls = "patch-hunk";
        return '<span class="patch-line ' + cls + '">' + esc(line) + '</span>';
      }).join("");
      inner = '<div class="patch-wrap"><pre class="patch-code" id="patchCode" tabindex="0" aria-label="Proposed patch for ' + esc(definition.file) + '"><code>' + lines + '</code></pre></div>' +
        '<div class="patch-tools">' +
        '<button class="secondary-button" type="button" data-action="copyPatch">Copy patch</button>' +
        '<p class="copy-status" id="copyStatus" role="status" aria-live="polite">' + esc(ui.copyStatus || "The patch was not applied or pushed.") + '</p>' +
        '</div>';
    }
    return '<section class="section" aria-labelledby="patchHeading">' +
      '<div class="section-head"><h3 id="patchHeading">Minimal patch</h3><p class="section-note">' + esc(definition.file) + '. Review it, then apply it locally if it fits.</p></div>' +
      inner +
      '</section>';
  }

  function logSection(record) {
    let inner;
    if (!record || record.events.length === 0) {
      inner = '<p class="log-empty">Nothing has been logged yet. Each saved step adds its measured time and result here.</p>';
    } else {
      inner = '<ol class="log-list">' + record.events.map(function (event) {
        return '<li class="log-item"><time class="log-time" datetime="' + esc(event.at) + '">' + esc(localTime(event.at)) + '</time>' +
          '<span class="log-kind">' + esc(event.kind) + '</span>' +
          '<span class="log-text">' + esc(event.text) + '</span></li>';
      }).join("") + '</ol>';
    }
    return '<section class="section" aria-labelledby="logHeading">' +
      '<div class="section-head"><h3 id="logHeading">Chronology</h3><p class="section-note">Actual local times and measured durations. The ruler clock is a separate plan.</p></div>' +
      inner +
      '</section>';
  }

  function connectorStateHtml() {
    if (!ui.connector) {
      return '<div class="connector-state"><p class="connector-state-title">Checking the local service and Sprite connector…</p><p>Nothing is sent to GitHub during this check.</p></div>';
    }
    if (ui.connector.available) {
      return '<div class="connector-state is-ready">' +
        '<p class="connector-state-title">GitHub connector ready</p>' +
        '<p>' + esc(ui.connector.message || "The Sprite can use its GitHub connector. No credential is stored here.") + '</p>' +
        '<p>No Authorization header is sent by this app. The Sprites gateway attaches the stored credential.</p>' +
        '</div>';
    }
    const title = ui.connector.code === "OFFLINE_NOTEBOOK" || ui.connector.code === "SERVICE_UNREACHABLE"
      ? "Local service not reachable from this page"
      : "GitHub connector not connected";
    return '<div class="connector-state is-missing">' +
      '<p class="connector-state-title">' + esc(title) + '</p>' +
      '<p>' + esc(ui.connector.message || "No GitHub connector is available to this Sprite.") + '</p>' +
      (ui.connector.nextStep ? '<p>' + esc(ui.connector.nextStep) + '</p>' : "") +
      '<p><button class="secondary-button" type="button" data-action="checkConnector"' + (ui.readingIssue ? " disabled" : "") + '>Check connector again</button></p>' +
      '</div>';
  }

  function issueMessageHtml() {
    const message = ui.issueMessage;
    if (!message) return "";
    if (message.type === "success") {
      return '<div class="issue-message" id="issueMessage" tabindex="-1" role="status">' +
        '<p class="message-title">' + esc(message.title) + '</p>' +
        '<p>' + esc(message.message) + '</p>' +
        '<p class="message-next">' + esc(message.nextStep) + '</p>' +
        '</div>';
    }
    return '<div class="issue-message is-error" id="issueMessage" tabindex="-1" role="alert">' +
      '<p class="message-code">' + esc(message.code || "CONNECTOR_ERROR") + '</p>' +
      '<p class="message-title">' + esc(message.title) + '</p>' +
      '<p>' + esc(message.message) + '</p>' +
      '<p class="message-next">' + esc(message.nextStep || "") + '</p>' +
      (message.retryable ? '<button class="secondary-button" type="button" id="retryIssue" data-action="retryIssue">Retry</button>' : "") +
      '</div>';
  }

  function sourcePanelHtml(def, record) {
    const issue = record ? record.issue : issueForCase(state.selectedCaseId);
    const form = ui.issueForm;
    const disabled = ui.readingIssue ? " disabled" : "";
    return '<details class="source-panel" id="sourcePanel"' + (ui.sourcePanelOpen ? " open" : "") + '>' +
      '<summary>Issue source and GitHub connector</summary>' +
      connectorStateHtml() +
      '<div class="issue-reader">' +
      '<div class="integration-block">' +
      '<h4>Read a GitHub issue</h4>' +
      '<p class="integration-copy">Uses the Sprite connector when this service runs inside an authorized Fly.io Sprite. The issue is added as context for <strong>' + esc(def.title) + '</strong>; the local tests and seed do not change.</p>' +
      '<form id="issueForm" novalidate>' +
      '<div class="issue-form-row">' +
      '<div class="field"><label for="issueRepo">Repository</label><input id="issueRepo" name="repo" type="text" value="' + esc(form.repo) + '" autocomplete="off" spellcheck="false" placeholder="owner/name"' + disabled + '></div>' +
      '<div class="field"><label for="issueNumber">Issue number</label><input id="issueNumber" name="number" type="text" inputmode="numeric" value="' + esc(form.number) + '" autocomplete="off" spellcheck="false" placeholder="412"' + disabled + '></div>' +
      '<div class="form-actions"><button class="secondary-button" type="submit" id="readIssueButton"' + disabled + '>' + (ui.readingIssue ? "Reading issue…" : "Read GitHub issue") + '</button></div>' +
      '</div>' +
      '</form>' +
      issueMessageHtml() +
      '</div>' +
      '<div class="integration-block">' +
      '<h4>Local sample issue</h4>' +
      '<p class="integration-copy">Checked-in sample data for this case. It works offline and is always labelled as a sample. It is not a live GitHub record.</p>' +
      '<button class="secondary-button sample-button" type="button" data-action="loadSample"' + disabled + '>Load local sample</button>' +
      '</div>' +
      '</div>' +
      '<p class="integration-foot">Current context: <strong>' + esc(sourceShort(issue) + " · " + issue.repository + "#" + issue.number) + '</strong>. Setup details are in <code>SPRITES.md</code>. Official connector documentation: <a href="' + esc(CONNECTOR_DOCS) + '" rel="noreferrer" target="_blank">Find and use connectors on Sprites 2</a>.</p>' +
      '</details>';
  }

  function robustnessNextStep(sweep) {
    if (sweep.correctedPassed < sweep.total) {
      return 'The corrected function failed ' + (sweep.total - sweep.correctedPassed) + ' of ' + sweep.total + ' seeds. Review the patch before applying it.';
    }
    if (sweep.originalFailures.length) {
      const seed = sweep.worst ? sweep.worst.seed : sweep.originalFailures[0];
      return 'The corrected function passed all ' + sweep.total + ' seeds; the original failed ' + sweep.originalFailures.length + '. Try seed ' + seed + ' in the workbench, then apply the one-line patch only if it matches your code.';
    }
    return 'Both functions passed all ' + sweep.total + ' seeds. This sweep found no failure; do not apply the patch on the strength of this case.';
  }

  function sweepWorstHtml(sweep) {
    let seed = null;
    let original = null;
    let corrected = null;
    let label = 'Worst counterexample';
    if (sweep.worst) {
      seed = sweep.worst.seed;
      original = sweep.worst.original;
      corrected = sweep.worst.corrected;
    } else if (sweep.correctedFailure) {
      seed = sweep.correctedFailure.seed;
      corrected = sweep.correctedFailure.run;
      label = 'First failure found';
    }
    if (seed === null) {
      return '<p class="sweep-clear">No original failure appeared in seeds ' + sweep.firstSeed + ' to ' + sweep.lastSeed + '. The saved seed remains the only failure evidence.</p>';
    }
    const restored = corrected.assertions[0];
    const parts = [];
    if (original) {
      const a = original.assertions[0];
      parts.push('Original: expected ' + issueValue(a) + ', received ' + receivedValue(a) + '.');
    }
    parts.push('Corrected: expected ' + issueValue(restored) + ', received ' + receivedValue(restored) + '.');
    return '<div class="sweep-worst">' +
      '<p class="sweep-worst-label">' + esc(label) + '</p>' +
      '<p class="sweep-worst-title">Seed <code>' + esc(seed) + '</code>' + (original ? ': original fails, corrected passes.' : ': corrected fails.') + '</p>' +
      '<p class="sweep-worst-detail">' + esc(parts.join(' ')) + '</p>' +
      '<button class="text-button" type="button" data-action="trySeed" data-seed="' + esc(seed) + '">Try seed ' + esc(seed) + '</button>' +
      '</div>';
  }

  function robustnessSectionHtml(definition, record) {
    if (!record || record.stage !== 'complete') return '';
    const sweep = record.robustness && record.robustness.ok ? record.robustness : null;
    const busy = ui.busy || ui.sweeping;
    const head = '<div class="section-head"><h3 id="robustnessHeading">Check beyond this seed</h3><p class="section-note">32 deterministic seeds, 0 to 31. Same local engine. No network call.</p></div>';
    if (!sweep) {
      return '<section class="section robustness" id="robustness" aria-labelledby="robustnessHeading">' + head +
        '<div class="sweep-intro">' +
        '<p><strong>The completed check used seed ' + esc(record.seed) + '.</strong> One seed does not show that the fix holds elsewhere. Run seeds ' + 0 + ' to ' + 31 + ' through the same local engine, for the original and corrected functions.</p>' +
        '<button class="secondary-button" type="button" data-action="runRobustness"' + (busy ? ' disabled' : '') + '>' + (ui.sweeping ? 'Checking seeds…' : 'Check 32 seeds') + '</button>' +
        '</div>' +
        (ui.robustnessNotice ? '<p class="sweep-notice" id="robustnessNotice" role="status">' + esc(ui.robustnessNotice) + '</p>' : '') +
        '</section>';
    }
    const originalCount = sweep.originalPassed + ' / ' + sweep.total;
    const correctedCount = sweep.correctedPassed + ' / ' + sweep.total;
    const failedOriginal = sweep.originalPassed < sweep.total;
    const failedCorrected = sweep.correctedPassed < sweep.total;
    return '<section class="section robustness" id="robustness" aria-labelledby="robustnessHeading">' + head +
      '<div class="sweep-counts" role="group" aria-label="Pass counts for seeds ' + sweep.firstSeed + ' to ' + sweep.lastSeed + '">' +
      '<div class="sweep-count ' + (failedOriginal ? 'is-bad' : 'is-good') + '"><span class="sweep-count-label">Original function</span><strong>' + esc(originalCount) + '</strong><span class="sweep-count-unit">passed</span></div>' +
      '<div class="sweep-count ' + (failedCorrected ? 'is-bad' : 'is-good') + '"><span class="sweep-count-label">Corrected function</span><strong>' + esc(correctedCount) + '</strong><span class="sweep-count-unit">passed</span></div>' +
      '</div>' +
      sweepWorstHtml(sweep) +
      '<p class="sweep-next"><strong>Next step.</strong> ' + esc(robustnessNextStep(sweep)) + '</p>' +
      '<div class="sweep-foot">' +
      '<p class="sweep-measured">Ran ' + esc(sweep.total) + ' seeds for both functions. Measured ' + esc(E.formatDuration(sweep.durationMs)) + ' at ' + esc(localTime(sweep.ranAt)) + '. The completed run above is unchanged.</p>' +
      '<button class="secondary-button" type="button" data-action="runRobustness"' + (busy ? ' disabled' : '') + '>' + (ui.sweeping ? 'Checking seeds…' : 'Check again') + '</button>' +
      '</div>' +
      (ui.robustnessNotice ? '<p class="sweep-notice" id="robustnessNotice" role="status">' + esc(ui.robustnessNotice) + '</p>' : '') +
      '</section>';
  }

  async function runRobustnessCheck() {
    if (ui.busy || ui.sweeping) return;
    const caseId = state.selectedCaseId;
    const record = recordForCase(caseId);
    if (!record || record.stage !== 'complete') return;
    ui.sweeping = true;
    ui.robustnessNotice = '';
    renderReport();
    const sweep = E.runRobustness(caseId);
    ui.sweeping = false;
    if (!sweep.ok) {
      ui.robustnessNotice = 'The sweep did not run: ' + sweep.error;
      renderReport();
      announce(ui.robustnessNotice, true);
      return;
    }
    record.robustness = sweep;
    addEvent(record, 'Multi-seed check', 'Seeds ' + sweep.firstSeed + '–' + sweep.lastSeed + ': original passed ' + sweep.originalPassed + ' of ' + sweep.total + ', corrected passed ' + sweep.correctedPassed + ' of ' + sweep.total + '.' + (sweep.worst ? ' Worst seed ' + sweep.worst.seed + '.' : ''));
    await checkpointRecord(record);
    renderReport();
    announce('Multi-seed check finished. Original passed ' + sweep.originalPassed + ' of ' + sweep.total + '. Corrected passed ' + sweep.correctedPassed + ' of ' + sweep.total + '.');
  }

  function tryRobustnessSeed(seed) {
    const caseId = state.selectedCaseId;
    const record = recordForCase(caseId);
    const sweep = record && record.robustness && record.robustness.ok ? record.robustness : null;
    if (!sweep || !Number.isInteger(seed) || seed < sweep.firstSeed || seed > sweep.lastSeed) return;
    state.seedInputs[caseId] = String(seed);
    delete state.seedErrors[caseId];
    ui.robustnessNotice = 'Seed ' + seed + ' is in the seed field. The completed check and sweep above are unchanged. Choose “Run this seed” to start a fresh check.';
    saveState();
    renderReport();
    window.requestAnimationFrame(function () {
      const input = document.getElementById('seedInput');
      if (input) {
        input.focus();
        input.select();
      }
    });
    announce('Seed ' + seed + ' placed in the workbench. The saved evidence is unchanged until you run it.', false);
  }

  function actionFor(definition, record, seedDirty) {
    if (ui.busy) {
      return { key: "stopCheck", label: "Stop check", hint: "Stops before the next saved step. A checkpoint already written is kept.", stop: true };
    }
    if (!record) {
      return { key: "runCheck", label: "Run check", hint: "Runs the original function twice with this seed, saves a checkpoint, and parks.", stop: false };
    }
    if (record.stage === "attempted") {
      return { key: "resumeCheck", label: "Continue check", hint: "Finishes the original pass, then parks at the checkpoint.", stop: false };
    }
    if (record.stage === "sleeping") {
      return { key: "resumeCheck", label: "Resume check", hint: "Wakes the checkpoint and runs the corrected function with the same seed.", stop: false };
    }
    if (seedDirty) {
      return { key: "runCheck", label: "Run this seed", hint: "Starts a fresh check with the seed above. The saved check and sweep stay in place until you press this.", stop: false };
    }
    return { key: "exportHandoff", label: "Export handoff", hint: "Downloads a Markdown handoff with expected and received values, the patch, and the log.", stop: false };
  }

  function renderReport() {
    const definition = currentCase();
    const caseId = definition.id;
    const record = recordForCase(caseId);
    const issue = record ? record.issue : issueForCase(caseId);
    const markers = E.timelineMarkers(definition, record, issue);
    const selected = selectedMarkerFor(caseId, record);
    const markerId = markers.some(function (item) { return item.id === selected; }) ? selected : "intake";
    const marker = markers.find(function (item) { return item.id === markerId; }) || markers[0];
    const evidence = buildEvidence(definition, record, markerId, issue);
    const seedValue = state.seedInputs[caseId];
    const seedError = state.seedErrors[caseId] || "";
    const parsedSeed = E.parseSeed(seedValue);
    const seedDirty = Boolean(record && (!parsedSeed.ok || parsedSeed.seed !== record.seed));
    const action = actionFor(definition, record, seedDirty);
    const status = queueStatus(record);
    const stageNote = ui.busy ? "Running the saved plan" : stageLabel(record);
    const selectedMarkerIndex = markers.findIndex(function (item) { return item.id === markerId; });

    let html = '<div class="report-topline">' +
      '<p class="issue-ref"><span class="source-tag' + (issue.source === "connector" ? " is-connector" : "") + '">' + esc(sourceShort(issue)) + '</span>' + esc(issue.repository + "#" + issue.number) + '</p>' +
      '<p class="stage-note"><strong>' + esc(stageNote) + '</strong>' + (record && record.stage === "complete" ? " · " + esc(status.text) : "") + '</p>' +
      '</div>' +
      '<h2 class="report-title" id="reportTitle">' + esc(definition.title) + '</h2>' +
      '<p class="issue-title">Issue: ' + esc(issue.title) + '</p>' +
      '<p class="report-synopsis">' + esc(definition.synopsis) + '</p>' +
      '<div class="run-bar">' +
      '<div class="seed-block">' +
      '<div class="seed-field"><label for="seedInput">Test seed</label><input id="seedInput" type="text" inputmode="text" autocomplete="off" spellcheck="false" value="' + esc(seedValue) + '" aria-invalid="' + (seedError ? "true" : "false") + '" aria-describedby="seedHint' + (seedError ? " seedError" : "") + '"' + (ui.busy ? " disabled" : "") + '></div>' +
      '<p class="seed-hint" id="seedHint">' + esc(definition.seedNote) + '</p>' +
      (seedError ? '<p class="seed-error" id="seedError" role="alert">' + esc(seedError) + '</p>' : "") +
      '</div>' +
      '<div class="next-step">' +
      '<button class="primary-button' + (action.stop ? " is-stop" : "") + '" id="primaryAction" type="button" data-action="' + esc(action.key) + '"' + ((ui.busy && action.key !== "stopCheck") ? " disabled" : "") + '>' + esc(action.label) + '</button>' +
      '<p class="next-hint" id="nextHint">' + esc(action.hint) + '</p>' +
      '</div>' +
      '</div>' +
      evidenceBlock(definition, record, markerId, evidence) +
      robustnessSectionHtml(definition, record) +
      patchSection(definition, record) +
      logSection(record) +
      (record ? '<div class="text-actions">' +
        '<button class="text-button" type="button" data-action="runAgain"' + (ui.busy ? " disabled" : "") + '>Run again with the seed above</button>' +
        (record.stage === "complete" ? '<button class="text-button" type="button" data-action="exportHandoff">Export handoff as Markdown</button>' : "") +
        '<span class="copy-status" id="exportStatus" role="status" aria-live="polite">' + esc(ui.exportStatus) + '</span>' +
        '</div>' : "") +
      sourcePanelHtml(definition, record);

    reportContentEl.innerHTML = html;

    const activeMarker = timelineEl.querySelector('[data-marker="' + markerId + '"]');
    if (activeMarker) {
      activeMarker.setAttribute("data-position", String(selectedMarkerIndex + 1));
    }
  }

  function renderAll() {
    renderTimeline();
    renderQueue();
    renderBatch();
    renderReport();
    updateSyncStatus();
    if (batch) ui.focusAfterRender=null;
    if (ui.focusAfterRender) {
      const selector = ui.focusAfterRender;
      ui.focusAfterRender = null;
      window.requestAnimationFrame(function () {
        const target = document.querySelector(selector);
        if (target && typeof target.focus === "function") target.focus({ preventScroll: false });
      });
    }
  }

  function renderReportWithFocus(selector) {
    ui.focusAfterRender = selector || null;
    renderReport();
  }

  /* ---------- Interaction ---------- */

  function selectCase(caseId, options) {
    if (!CASE_IDS.includes(caseId)) return;
    if (ui.busy) return;
    state.selectedCaseId = caseId;
    saveState();
    ui.issueMessage = null;
    ui.copyStatus = "";
    ui.exportStatus = "";
    ui.robustnessNotice = "";
    if (options && options.focus) ui.focusAfterRender = '.case-button[data-case="' + caseId + '"]';
    renderAll();
    if (options && options.scroll) {
      reportEl.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
  }

  function selectMarker(markerId, options) {
    if (!MARKER_IDS.includes(markerId)) return;
    state.selectedMarkers[state.selectedCaseId] = markerId;
    saveState();
    ui.copyStatus = "";
    if (options && options.focus) ui.focusAfterRender = '[data-marker="' + markerId + '"]';
    renderTimeline();
    renderReport();
    if (options && options.focus) {
      const selector = ui.focusAfterRender;
      ui.focusAfterRender = null;
      window.requestAnimationFrame(function () {
        const target = document.querySelector(selector);
        if (target) {
          target.focus();
          target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
        }
      });
    }
  }

  queueEl.addEventListener("click", function (event) {
    const button = event.target.closest("[data-case]");
    if (!button) return;
    const same = button.getAttribute("data-case") === state.selectedCaseId;
    selectCase(button.getAttribute("data-case"), { focus: true, scroll: window.matchMedia("(max-width: 720px)").matches && !same });
    if (same) announce("Already showing " + currentCase().title + ".");
  });

  timelineEl.addEventListener("click", function (event) {
    const button = event.target.closest("[data-marker]");
    if (!button) return;
    selectMarker(button.getAttribute("data-marker"), { focus: false });
    const replacement = timelineEl.querySelector('[data-marker="' + button.getAttribute("data-marker") + '"]');
    if (replacement) replacement.focus();
  });

  timelineEl.addEventListener("keydown", function (event) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const button = event.target.closest("[data-marker]");
    if (!button) return;
    const index = MARKER_IDS.indexOf(button.getAttribute("data-marker"));
    if (index < 0) return;
    const next = event.key === "ArrowRight" ? Math.min(MARKER_IDS.length - 1, index + 1) : Math.max(0, index - 1);
    if (next === index) return;
    event.preventDefault();
    selectMarker(MARKER_IDS[next], { focus: true });
  });

  reportContentEl.addEventListener("click", function (event) {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.getAttribute("data-action");
    if (action === "stopCheck") interruptCheck();
    else if (action === "runCheck") startNewCheck();
    else if (action === "resumeCheck") resumeCheck();
    else if (action === "runAgain") runAgain();
    else if (action === "exportHandoff") exportHandoff();
    else if (action === "copyPatch") copyPatch();
    else if (action === "loadSample") loadSampleIssue();
    else if (action === "retryIssue") readGithubIssue();
    else if (action === "checkConnector") checkConnectorAgain();
    else if (action === "runRobustness") runRobustnessCheck();
    else if (action === "trySeed") tryRobustnessSeed(Number(button.getAttribute("data-seed")));
  });

  async function checkConnectorAgain() {
    ui.connector = null;
    ui.connectorChecked = false;
    ui.focusAfterRender = "#sourcePanel summary";
    renderReport();
    await refreshConnectorStatus({ quiet: false });
    renderReport();
    const stateText = ui.connector && ui.connector.available ? "The GitHub connector is ready." : "The GitHub connector is still not available. The reason is shown in the panel.";
    announce(stateText, !(ui.connector && ui.connector.available));
  }

  reportContentEl.addEventListener("submit", function (event) {
    if (!event.target || event.target.id !== "issueForm") return;
    event.preventDefault();
    readGithubIssue();
  });

  reportContentEl.addEventListener("input", function (event) {
    const target = event.target;
    if (!target || !target.id) return;
    if (target.id === "seedInput") {
      state.seedInputs[state.selectedCaseId] = target.value;
      delete state.seedErrors[state.selectedCaseId];
      target.setAttribute("aria-invalid", "false");
      const oldError = document.getElementById("seedError");
      if (oldError) oldError.remove();
      saveState();
    } else if (target.id === "issueRepo") {
      ui.issueForm.repo = target.value;
    } else if (target.id === "issueNumber") {
      ui.issueForm.number = target.value;
    }
  });

  reportContentEl.addEventListener("toggle", function (event) {
    if (event.target && event.target.id === "sourcePanel") {
      ui.sourcePanelOpen = Boolean(event.target.open);
    }
  }, true);

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && !ui.busy && ui.serverMode) {
      hydrateFromService();
    }
  });

let batch = false;
  let queueMessage = "";
  const runQueue = document.getElementById("runQueue");
  const queueNote = document.getElementById("queueNote");
  const queueMeter = document.getElementById("queueMeter");

  function renderBatch(){
    const done=CASE_IDS.filter(id=>recordForCase(id)?.stage==="complete");
    const pending=CASE_IDS.some(id=>recordForCase(id)?.stage==="attempted" || recordForCase(id)?.stage==="sleeping");
    runQueue.disabled=ui.busy && !batch;
    runQueue.textContent=batch?"Pause queue":done.length===CASE_IDS.length?"Export all reports":pending||done.length?"Continue queue":"Run all checks";
    queueMeter.max=CASE_IDS.length;
    queueMeter.value=done.length;
    const count=done.length+" of "+CASE_IDS.length+" complete";
    const repeated=done.filter(id=>recordForCase(id).runs.original.every(run=>!run.passed)).length;
    const passed=done.filter(id=>recordForCase(id).runs.corrected?.passed).length;
    const report=done.length===CASE_IDS.length
      ? repeated+" reproduced twice. "+passed+" of "+done.length+" corrected checks passed. No patches applied."
      : queueMessage;
    queueNote.textContent=count+". "+(batch?"Checking "+E.getCase(state.selectedCaseId).title+"…":report);
  }

  function exportBatch(){
    const notes=CASE_IDS.map(id=>{
      const r=recordForCase(id);
      return E.handoffMarkdown(r,r.issue||issueForCase(id));
    });
    const a=document.createElement("a");
    const url=URL.createObjectURL(new Blob([notes.join("\n\n---\n\n")],{type:"text/markdown;charset=utf-8"}));
    a.href=url;
    a.download="afterhours-queue.md";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
  }

  runQueue.addEventListener("click", async ()=>{
    if(batch){
      queueMessage="Paused. Continue when ready.";
      await interruptCheck();
      return;
    }
    if(ui.busy)return;
    const pending=CASE_IDS.filter(id=>recordForCase(id)?.stage!=="complete");
    if(!pending.length){exportBatch();return;}
    batch=true;
    queueMessage="";
    try{
      for(const id of pending){
        if(!batch)break;
        selectCase(id);
        if(!recordForCase(id)) await startNewCheck();
        if(!batch)break;
        if(!recordForCase(id)){
          queueMessage="Check the seed and try again.";
          break;
        }
        if(recordForCase(id).stage==="attempted") await resumeCheck();
        if(batch && recordForCase(id)?.stage==="sleeping") await resumeCheck();
        if(!batch)break;
        if(recordForCase(id)?.stage!=="complete"){
          queueMessage="Review the interrupted check.";
          break;
        }
      }
      if(batch && CASE_IDS.every(id=>recordForCase(id)?.stage==="complete")) announce("The queue is ready for review.");
    } finally {
      batch=false;
      renderBatch();
      runQueue.focus({preventScroll:true});
    }
  });


  ui.issueForm = { repo: "acme/storefront", number: "412" };
  renderAll();
  if (startupNotice) {
    announce(startupNotice, true);
    syncStatusEl.textContent = startupNotice;
    syncStatusEl.classList.add("is-error");
  }
  initService();
})();
