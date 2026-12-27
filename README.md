# Afterhours

Reproduce a checkout regression, pause on disk and resume the same case.

[Open the demo](https://icecubesaad.github.io/afterhours-checks/) · [Watch the walkthrough](https://icecubesaad.github.io/afterhours-checks/demo.mp4) · [Transcript](demo.srt)

Open the local example, run Checkout rounding with seed 16, reload the page and choose Resume. Both initial runs return 1.00 and the corrected function returns 1.01. The notebook lets a human select a local suite. The independent command-line agent below routes an issue to one of the reviewed suites.

### Agent and test service

Use Node 20 or later. No third-party dependencies are needed.

```sh
npm test
node watch.js --sample checkout-rounding --park
node watch.js --sample checkout-rounding
```

The first process stores two results under .afterhours/watch. The next reads the same checkpoint and tests the proposed change. The agent never evaluates issue text. It understands rounding, coupon expiration and empty basket reports. It returns needs-review if a report does not match a single suite. A changed report has its own checkpoint. The patches refer to the included examples only.

On an authenticated Fly Sprite, follow [SPRITES.md](SPRITES.md) and copy watch.js too. Use node watch.js OWNER/REPO NUMBER --park and then repeat without --park to test the live connector. Keep the service private. The public demo runs only local examples. Live connector and sleep/resume verification remain pending.

27 Node checks passed, including resume, invalid connector data and a passing control.

![Demo](preview.png)
