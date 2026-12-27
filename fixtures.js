/* Local sample data. These issues are fixtures, not live GitHub records. */
(function (root) {
  "use strict";

  const SAMPLE_ISSUES = {
    "acme/storefront#412": {
      source: "sample",
      repository: "acme/storefront",
      number: 412,
      title: "Checkout shows 1.00 for a 1.005 subtotal",
      state: "open",
      author: "sample-reporter",
      labels: ["bug", "checkout", "sample"],
      body: "A cart with one 1.005 item is rounded to 1.00 at checkout. The order summary shows 1.01 before the final cent rounding step. Expected 1.01, received 1.00.\n\nThis fixture is included with Afterhours. It is not a live GitHub issue.",
      url: null,
      fetchedAt: null
    },
    "acme/storefront#418": {
      source: "sample",
      repository: "acme/storefront",
      number: 418,
      title: "Coupon rejected at the exact expiry second",
      state: "open",
      author: "sample-reporter",
      labels: ["bug", "coupon", "flaky", "sample"],
      body: "A coupon that expires at 12:00:00 is sometimes active at 11:59:59 and rejected at 12:00:00. The failure is intermittent because the test clock changes with the seed.\n\nSample fixture. Seed 2026 lands on the boundary; seed 7 lands two minutes before it.",
      url: null,
      fetchedAt: null
    },
    "acme/storefront#421": {
      source: "sample",
      repository: "acme/storefront",
      number: 421,
      title: "Empty basket may show a non-zero total",
      state: "open",
      author: "sample-reporter",
      labels: ["needs-repro", "sample"],
      body: "A report from the overnight queue says an empty basket showed a non-zero total. No steps to reproduce were included.\n\nSample fixture. This case is kept as a passing control.",
      url: null,
      fetchedAt: null
    }
  };

  function forCase(caseId) {
    const map = {
      "checkout-rounding": "acme/storefront#412",
      "expiry-boundary": "acme/storefront#418",
      "empty-basket": "acme/storefront#421"
    };
    const key = map[caseId] || "acme/storefront#412";
    return JSON.parse(JSON.stringify(SAMPLE_ISSUES[key]));
  }

  root.AfterhoursFixtures = { SAMPLE_ISSUES: SAMPLE_ISSUES, forCase: forCase };
})(typeof globalThis !== "undefined" ? globalThis : this);
