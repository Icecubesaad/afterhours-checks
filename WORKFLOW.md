# Resume a whole queue

[Launch Afterhours](https://icecubesaad.github.io/afterhours-checks/) and choose **Run all checks** in a fresh browser.

Pause during the second check and reload. Continue the queue. The first check keeps its checkpoint ID, and the interrupted check resumes from its saved attempt.

The default seeds reproduce two failures twice. The third report stays unconfirmed. Export all three reports in one Markdown file with original and corrected results.

![Resume a whole queue](workflow.png)

[Phone screenshot](workflow-mobile.png)

## Scope

The public preview runs three reviewed sample tests in your browser. A live Fly Sprite and GitHub connector still need verification.

## Reproduce this check

Use Python 3.11 or later with Playwright. The test opens an ephemeral loopback server, checks the workflow at 1440 and 390 pixels and reports any failures.

```sh
python -m pip install playwright
python -m playwright install chromium
python verify_workflow.py
```

To test the published version, add `--live`. The original narrated walkthrough covers the base workflow.
