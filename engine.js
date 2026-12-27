/* Afterhours test engine. No dependencies, no network, no eval.
 * Works in the browser (window.AfterhoursEngine) and in Node (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AfterhoursEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_SEED = 4294967295;

  const CASES = [
    {
      id: "checkout-rounding",
      title: "Checkout rounding",
      issueRef: "acme/storefront#412",
      file: "checkout.js",
      seed: "16",
      seedNote: "Seed 16 selects the 1.005 subtotal on this device. Other seeds select other subtotals.",
      synopsis: "A 1.005 subtotal is charged as 1.00 after the cent rounding step.",
      question: "Does the rounding step stay correct for the subtotal selected by this seed?",
      buggyName: "roundMoney",
      buggySource: [
        "function roundMoney(amount) {",
        "  return Math.round(amount * 100) / 100;",
        "}"
      ],
      fixedSource: [
        "function roundMoney(amount) {",
        "  return Math.round((amount + Number.EPSILON) * 100) / 100;",
        "}"
      ],
      patch: [
        "--- a/checkout.js",
        "+++ b/checkout.js",
        "@@ -1,3 +1,3 @@",
        " function roundMoney(amount) {",
        "-  return Math.round(amount * 100) / 100;",
        "+  return Math.round((amount + Number.EPSILON) * 100) / 100;",
        " }"
      ].join("\n"),
      buggy: function roundMoney(amount) {
        return Math.round(amount * 100) / 100;
      },
      fixed: function roundMoney(amount) {
        return Math.round((amount + Number.EPSILON) * 100) / 100;
      },
      suite: function (variant, seed, fn) {
        const amounts = [
          { value: 1.005, expected: 1.01 },
          { value: 8.985, expected: 8.99 },
          { value: 2.675, expected: 2.68 },
          { value: 10, expected: 10 }
        ];
        const picked = amounts[seed % amounts.length];
        const received = fn(picked.value);
        return [
          {
            name: "Rounds the seeded subtotal to cents",
            input: "subtotal " + picked.value.toFixed(3),
            expected: picked.expected,
            received: received,
            display: "money",
            passed: Object.is(received, picked.expected)
          }
        ];
      }
    },
    {
      id: "expiry-boundary",
      title: "Expiry boundary",
      issueRef: "acme/storefront#418",
      file: "coupon.js",
      seed: "2026",
      seedNote: "Seed 2026 lands on the expiry second. Seed 7 lands two minutes before it and passes.",
      synopsis: "A coupon used on its exact expiry second is rejected. Nearby seconds pass, so the failure comes and goes with the seed.",
      question: "Is the coupon still active at the second it expires?",
      buggyName: "isCouponActive",
      buggySource: [
        "function isCouponActive(now, expiresAt) {",
        "  return now < expiresAt;",
        "}"
      ],
      fixedSource: [
        "function isCouponActive(now, expiresAt) {",
        "  return now <= expiresAt;",
        "}"
      ],
      patch: [
        "--- a/coupon.js",
        "+++ b/coupon.js",
        "@@ -1,3 +1,3 @@",
        " function isCouponActive(now, expiresAt) {",
        "-  return now < expiresAt;",
        "+  return now <= expiresAt;",
        " }"
      ].join("\n"),
      buggy: function isCouponActive(now, expiresAt) {
        return now < expiresAt;
      },
      fixed: function isCouponActive(now, expiresAt) {
        return now <= expiresAt;
      },
      suite: function (variant, seed, fn) {
        const random = mulberry32(seed);
        const offsetMinutes = Math.floor(random() * 5) - 2;
        const expiresAt = Date.UTC(2026, 0, 15, 12, 0, 0);
        const now = expiresAt + offsetMinutes * 60000;
        const expected = offsetMinutes <= 0;
        const received = fn(now, expiresAt);
        return [
          {
            name: "Coupon is active up to and including expiry",
            input: seedPadding(now) + " against expiry 12:00:00 UTC",
            expected: expected,
            received: received,
            display: "boolean",
            passed: Object.is(received, expected)
          }
        ];
      }
    },
    {
      id: "empty-basket",
      title: "Empty basket handling",
      issueRef: "acme/storefront#421",
      file: "basket.js",
      seed: "3",
      seedNote: "This case does not vary with the seed. It keeps the check useful when a report does not reproduce.",
      synopsis: "An empty basket should cost nothing. The reported failure does not reproduce here.",
      question: "Does an empty basket stay at zero before and after the proposed change?",
      buggyName: "basketTotal",
      buggySource: [
        "function basketTotal(subtotal, itemCount) {",
        "  if (itemCount === 0) return 0;",
        "  return Math.max(0, subtotal - subtotal * 0.1);",
        "}"
      ],
      fixedSource: [
        "function basketTotal(subtotal, itemCount) {",
        "  if (itemCount === 0) return 0;",
        "  return Math.max(0, subtotal - subtotal * 0.1);",
        "}"
      ],
      patch: "",
      buggy: function basketTotal(subtotal, itemCount) {
        if (itemCount === 0) return 0;
        return Math.max(0, subtotal - subtotal * 0.1);
      },
      fixed: function basketTotal(subtotal, itemCount) {
        if (itemCount === 0) return 0;
        return Math.max(0, subtotal - subtotal * 0.1);
      },
      suite: function (variant, seed, fn) {
        const total = fn(0, 0);
        return [
          {
            name: "Empty basket totals to zero",
            input: "0 items, 0.00 subtotal",
            expected: 0,
            received: total,
            display: "money",
            passed: Object.is(total, 0)
          }
        ];
      }
    }
  ];

  function seedPadding(ms) {
    const d = new Date(ms);
    function two(n) { return String(n).padStart(2, "0"); }
    return two(d.getUTCHours()) + ":" + two(d.getUTCMinutes()) + ":" + two(d.getUTCSeconds());
  }

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function now() {
    if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
      return performance.now();
    }
    return Date.now();
  }

  function getCase(id) {
    return CASES.find(function (item) { return item.id === id; }) || null;
  }

  function parseSeed(input) {
    const raw = String(input == null ? "" : input).trim();
    if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(raw)) {
      return { ok: false, error: "Seed must be a whole number from 0 to 4294967295." };
    }
    const seed = /^0x/i.test(raw) ? parseInt(raw, 16) : Number(raw);
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > MAX_SEED) {
      return { ok: false, error: "Seed must be a whole number from 0 to 4294967295." };
    }
    return { ok: true, seed: seed };
  }

  function displayValue(value, display, useUnicode) {
    if (display === "money") {
      return Number(value).toFixed(2);
    }
    if (display === "boolean") {
      return value ? (useUnicode === false ? "true" : "true") : "false";
    }
    return String(value);
  }

  function runCheck(caseId, variant, seedInput) {
    const definition = getCase(caseId);
    if (!definition) {
      return { ok: false, error: "Unknown case. Pick one of the three local cases." };
    }
    if (variant !== "buggy" && variant !== "fixed") {
      return { ok: false, error: "Unknown function variant." };
    }
    const parsed = parseSeed(seedInput);
    if (!parsed.ok) return parsed;

    const fn = variant === "buggy" ? definition.buggy : definition.fixed;
    const started = now();
    let assertions;
    try {
      assertions = definition.suite(variant, parsed.seed, fn);
    } catch (error) {
      return { ok: false, error: "The local test threw: " + error.message };
    }
    const elapsed = now() - started;
    const durationMs = Math.max(0, Math.round(elapsed * 1000) / 1000);
    const passed = assertions.every(function (item) { return item.passed; });

    return {
      ok: true,
      id: newRunId(),
      caseId: definition.id,
      variant: variant,
      variantLabel: variant === "buggy" ? "Original function" : "Corrected function",
      seed: parsed.seed,
      passed: passed,
      durationMs: durationMs,
      assertions: assertions,
      ranAt: new Date().toISOString()
    };
  }

  function runRobustness(caseId) {
    const definition = getCase(caseId);
    if (!definition) {
      return { ok: false, error: "Unknown case. Pick one of the three local cases." };
    }
    const total = 32;
    const started = now();
    const originalFailures = [];
    const correctedFailures = [];
    let originalPassed = 0;
    let correctedPassed = 0;
    let worst = null;
    let correctedFailure = null;

    for (let seed = 0; seed < total; seed += 1) {
      const original = runCheck(caseId, "buggy", seed);
      const corrected = runCheck(caseId, "fixed", seed);
      if (!original.ok || !corrected.ok) {
        return { ok: false, error: (original.ok ? corrected : original).error };
      }
      if (original.passed) originalPassed += 1;
      else originalFailures.push(seed);
      if (corrected.passed) correctedPassed += 1;
      else correctedFailures.push(seed);

      if (!original.passed && corrected.passed && !worst) {
        worst = { seed: seed, original: original, corrected: corrected };
      }
      if (!corrected.passed && !correctedFailure) {
        correctedFailure = { seed: seed, run: corrected };
      }
    }

    if (!worst && originalFailures.length) {
      const seed = originalFailures[0];
      const original = runCheck(caseId, "buggy", seed);
      const corrected = runCheck(caseId, "fixed", seed);
      if (original.ok && corrected.ok) worst = { seed: seed, original: original, corrected: corrected };
    }

    const elapsed = now() - started;
    return {
      ok: true,
      caseId: definition.id,
      total: total,
      firstSeed: 0,
      lastSeed: total - 1,
      originalPassed: originalPassed,
      correctedPassed: correctedPassed,
      originalFailures: originalFailures,
      correctedFailures: correctedFailures,
      worst: worst,
      correctedFailure: correctedFailure,
      durationMs: Math.max(0, Math.round(elapsed * 1000) / 1000),
      ranAt: new Date().toISOString()
    };
  }

  function buildPatch(caseId, originalPassed) {
    const definition = getCase(caseId);
    if (!definition) return "";
    return originalPassed ? "" : definition.patch;
  }

  function newRunId() {
    return "run_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  function newCheckpointId() {
    return "chk_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms)) return "not measured";
    if (ms < 1) return ms.toFixed(3) + " ms";
    if (ms < 100) return ms.toFixed(2) + " ms";
    return ms.toFixed(1) + " ms";
  }

  function formatDifference(expected, received, display) {
    if (display === "money") {
      return Number(received).toFixed(2) + " received, " + Number(expected).toFixed(2) + " expected";
    }
    return String(received) + " received, " + String(expected) + " expected";
  }

  function timelineMarkers(definition, record, issue) {
    const original = record && record.runs ? record.runs.original : [];
    const buggyRuns = original || [];
    const corrected = record && record.runs ? record.runs.corrected : null;
    const first = buggyRuns[0] || null;
    const second = buggyRuns[1] || null;
    const complete = record && record.stage === "complete";
    const checkpoint = record && record.checkpointId ? record.checkpointId : null;
    const sourceLabel = issue && issue.source === "connector" ? "GitHub connector" : "Local sample";

    function attemptState(run) {
      if (!run) return "planned";
      return run.passed ? "passed" : "failed";
    }

    return [
      {
        id: "intake",
        clock: "23:40",
        title: "Issue read",
        state: record && record.issue ? "done" : "planned",
        markerWord: "Issue",
        body: sourceLabel + " · " + definition.issueRef
      },
      {
        id: "attempt-1",
        clock: "00:10",
        title: "Original run 1",
        state: attemptState(first),
        markerWord: "Run 1",
        body: first ? (first.passed ? "Passed" : "Failed") + " · " + formatDuration(first.durationMs) : "Not run"
      },
      {
        id: "attempt-2",
        clock: "00:16",
        title: "Original run 2",
        state: attemptState(second),
        markerWord: "Run 2",
        body: second ? (second.passed ? "Passed" : "Failed") + " · same seed " + second.seed : "Not run"
      },
      {
        id: "sleep",
        clock: "02:25",
        title: "Checkpoint saved",
        state: checkpoint && buggyRuns.length >= 2 ? "done" : "planned",
        markerWord: "Sleep",
        body: checkpoint && buggyRuns.length >= 2 ? checkpoint : "Checkpoint pending"
      },
      {
        id: "wake",
        clock: "06:05",
        title: "Check resumed",
        state: record && (record.stage === "complete" || record.resumedAt) ? "done" : "planned",
        markerWord: "Wake",
        body: record && record.resumedAt ? "Restored from checkpoint" : "Waiting to resume"
      },
      {
        id: "corrected",
        clock: "06:11",
        title: "Corrected run",
        state: corrected ? (corrected.passed ? "passed" : "failed") : "planned",
        markerWord: corrected && corrected.passed ? "Pass" : "Fix",
        body: corrected ? (corrected.passed ? "Passed" : "Failed") + " · " + formatDuration(corrected.durationMs) : "Not run"
      }
    ];
  }

  function handoffMarkdown(record, issue) {
    const definition = getCase(record.caseId);
    if (!definition) return "";
    const lines = [];
    const original = record.runs.original || [];
    const corrected = record.runs.corrected;
    const patch = buildPatch(record.caseId, original.some(function (run) { return run.passed; }) && !original.some(function (run) { return !run.passed; }));
    const reproduced = original.length === 2 && original.every(function (run) { return !run.passed; });

    lines.push("# Afterhours handoff: " + definition.title);
    lines.push("");
    lines.push("- Case: `" + record.caseId + "`");
    lines.push("- Issue: " + (issue ? issue.title + " (" + issue.repository + "#" + issue.number + ")" : definition.issueRef));
    lines.push("- Issue source: " + (issue ? sourceDescription(issue) : "local sample"));
    lines.push("- Seed: `" + record.seed + "`");
    lines.push("- Checkpoint: `" + (record.checkpointId || "none") + "`");
    lines.push("- Stage: " + record.stage);
    lines.push("- Reproduced twice with the same seed: " + (reproduced ? "yes" : "no"));
    lines.push("");
    lines.push("## Expected and received");
    lines.push("");
    original.concat(corrected ? [corrected] : []).forEach(function (run) {
      run.assertions.forEach(function (assertion) {
        lines.push("- " + run.variantLabel + ": expected " + displayValue(assertion.expected, assertion.display) +
          ", received " + displayValue(assertion.received, assertion.display) +
          " (" + assertion.input + "). Measured " + formatDuration(run.durationMs) + ".");
      });
    });
    if (record.robustness && record.robustness.ok) {
      const sweep = record.robustness;
      lines.push("");
      lines.push("## Multi-seed check");
      lines.push("");
      lines.push("- Seeds tested: " + sweep.firstSeed + " to " + sweep.lastSeed + " (" + sweep.total + " seeds, run with the same local engine).");
      lines.push("- Original function: " + sweep.originalPassed + " of " + sweep.total + " passed.");
      lines.push("- Corrected function: " + sweep.correctedPassed + " of " + sweep.total + " passed.");
      if (sweep.worst) {
        const a = sweep.worst.original.assertions[0];
        const b = sweep.worst.corrected.assertions[0];
        lines.push("- Worst counterexample: seed " + sweep.worst.seed + ". Original expected " + displayValue(a.expected, a.display) + ", received " + displayValue(a.received, a.display) + ". Corrected expected " + displayValue(b.expected, b.display) + ", received " + displayValue(b.received, b.display) + ".");
      } else {
        lines.push("- Worst counterexample: none found in this bounded sweep.");
      }
      lines.push("- Measured sweep time: " + formatDuration(sweep.durationMs) + " on this device.");
    }
    lines.push("");
    lines.push("## Proposed patch");
    lines.push("");
    if (patch) {
      lines.push("```diff");
      lines.push(patch);
      lines.push("```");
    } else {
      lines.push("No patch. The original function passed this seeded case. Do not change code for a failure that did not reproduce.");
    }
    lines.push("");
    lines.push("## Issue text");
    lines.push("");
    lines.push("> " + String(issue && issue.title ? issue.title : definition.synopsis));
    if (issue && issue.body) {
      lines.push(">");
      String(issue.body).split(/\r?\n/).forEach(function (line) { lines.push("> " + line); });
    }
    lines.push("");
    lines.push("## Log");
    lines.push("");
    lines.push("Clock labels on the timeline are an illustrative overnight plan. Durations and log timestamps below were measured on this device.");
    lines.push("");
    (record.events || []).forEach(function (event) {
      lines.push("- " + event.at + " · " + event.kind + " · " + event.text);
    });
    lines.push("");
    lines.push("## Next decision");
    lines.push("");
    if (record.stage !== "complete") {
      lines.push("Resume this check before reviewing the patch.");
    } else if (patch) {
      lines.push("Review the one-line patch, then apply it to `" + definition.file + "` locally if it matches your code. Nothing was pushed.");
    } else {
      lines.push("Close the check as not reproduced and ask for a failing seed or a different environment.");
    }
    lines.push("");
    lines.push("Generated by Afterhours. The patch was never applied automatically.");
    return lines.join("\n");
  }

  function sourceDescription(issue) {
    if (!issue) return "local sample";
    if (issue.source === "connector") {
      return "GitHub through the Sprites connector (" + issue.repository + "#" + issue.number + ")";
    }
    return "local sample fixture (" + issue.repository + "#" + issue.number + ")";
  }

  return {
    MAX_SEED: MAX_SEED,
    CASES: CASES,
    getCase: getCase,
    parseSeed: parseSeed,
    runCheck: runCheck,
    runRobustness: runRobustness,
    buildPatch: buildPatch,
    timelineMarkers: timelineMarkers,
    handoffMarkdown: handoffMarkdown,
    displayValue: displayValue,
    formatDuration: formatDuration,
    formatDifference: formatDifference,
    newCheckpointId: newCheckpointId,
    sourceDescription: sourceDescription
  };
});
