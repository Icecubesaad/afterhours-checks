# Run Afterhours on a Fly.io Sprite

This guide follows the official Fly.io Sprites 2 documentation. The local notebook and all tests work without a Sprite. The Sprite is required only for the live connector and for keeping the notebook on a durable disk.

Official references:

- Get started with Sprites 2: <https://docs.fly.io/sprites/sprites-2/getting-started>
- Find and use connectors on Sprites 2: <https://docs.fly.io/sprites/sprites-2/connectors>
- Connectors: <https://docs.fly.io/sprites/concepts/connectors>
- Per-service URLs: <https://docs.fly.io/sprites/concepts/services>

## 1. Create the Sprite

Install or update `flyctl` (v0.5.34 or later), then sign in to the Fly.io account that will own the Sprite and its connector.

```sh
fly auth login
fly sprites create -o <org-slug> --skip-console --label afterhours afterhours
fly sprites use -o <org-slug> afterhours
```

The `afterhours` label is used by the connector access policy below. Nothing in this project needs a Fly.io token at runtime.

## 2. Copy the project into the Sprite

From the project folder on your machine:

```sh
tar --exclude=.afterhours --exclude=.git -czf afterhours.tar.gz \
  index.html styles.css favicon.svg engine.js fixtures.js app.js \
  server.js watch.js lib fixtures package.json README.md SPRITES.md

scp afterhours.tar.gz afterhours--default-<org-slug>@sprites.dev:/home/sprite/afterhours.tar.gz

ssh afterhours--default-<org-slug>@sprites.dev \
  'mkdir -p /home/sprite/afterhours && tar -xzf /home/sprite/afterhours.tar.gz -C /home/sprite/afterhours'
```

The project has no dependencies to install. Node.js is already present on the Sprites base image.

## 3. Connect GitHub without putting a key in the Sprite

In the Fly.io dashboard:

1. Open the organization, then **Sprites**, then **Connectors**.
2. Choose **Add connector**, then **GitHub**, and complete the GitHub OAuth flow. The connector stores the credential in the organization. The Sprite never sees it.
3. Open the connector and configure **Sprite access**. Turn off **Allow all sprites**. Use either the label `afterhours` or the name prefix `afterhours`, then save the policy. A connector with no access policy denies every Sprite.
4. Leave the endpoint allow-list at its default for this demo. The app only reads `GET /repos/<owner>/<name>/issues/<number>`. If you restrict paths, allow `/repos/*` or the exact issue path.

Check the connection from inside the Sprite:

```sh
ssh afterhours--default-<org-slug>@sprites.dev
sprite-env connectors find github
```

The result must have `"match": "connected"`. Use the `connector.gateway_base_url` it returns. `server.js` runs the same lookup itself through `sprite-env connectors find github` and never sends an `Authorization` header. The Sprites gateway attaches the stored credential.

Useful failure states, all shown in the browser's **Issue source and GitHub connector** panel:

| Lookup `match` | What the page shows |
| --- | --- |
| `connected` | "GitHub connector ready" |
| `restricted` | "GitHub connector not connected", with the policy reason and next step |
| `available` | "GitHub connector not connected", with the dashboard setup direction |
| `none` | "GitHub connector not connected", with the add-connector direction |
| command missing | "GitHub connector not connected"; this is expected outside a Sprite |

## 4. Register the web service

Inside the Sprite, from `/home/sprite/afterhours`:

```sh
sprite-env service register http --port 8080 --protocol http \
  --cwd /home/sprite/afterhours --restart always --env PORT=8080 \
  -- node server.js
```

The current Sprites 2 service syntax is `sprite-env service register <name> --port ... --protocol http -- <command>`. The app listens on `0.0.0.0` and reads `PORT`; the default port is 8787 for local use.

Check it:

```sh
sprite-env service list
sprite-env service status http
sprite-env service logs http
```

From outside the Sprite:

```sh
fly sprites info -s afterhours
fly sprites proxy -s afterhours 8080
```

The `http` service URL is private to the organization by default. Keep it private for the entry. Opening it in a browser signed in to Fly.io, or through `fly sprites proxy`, is enough for a demo. Do not make it public unless you intend to expose the notebook; doing so would also expose the sample checkpoint API.

## 5. Sleep and resume

Sprites sleep after their idle timeout (30 seconds by default) and wake on the next request. The project folder and `.afterhours/checkpoints.jsonl` live on the durable disk, so the notebook comes back with its saved revisions.

The notebook itself is the demo of sleep and resume:

1. Run a check and let it park at the checkpoint.
2. Stop using the page and let the Sprite sleep.
3. Send another request (reload the page).
4. The Sprite wakes, `server.js` reads the same JSONL file, and the parked check is still there. Resume it to run the corrected function.

Nothing here schedules a real overnight job. The overnight clock on the timeline is an illustrative plan. Actual runs happen when a person presses the button.

## 6. What was verified in this run

- The connector commands and gateway behavior are taken from the official documentation linked above.
- This workspace did not have Fly.io credentials, a running Sprite, or a shell. Therefore no Sprite was created, no connector was authorized, and no live request was sent through `sprite.internal` or `api.sprites.dev` during this run.
- The connector adapter, failure states, request validation, and response parsing are covered by the local Node tests using injected fetch and lookup functions. Those tests do not replace the live qualification step.

## Cleanup

Only destroy a Sprite you created for this entry, and only after you no longer need the evidence.

```sh
fly sprites destroy -s afterhours
```

Remove the GitHub connector in the Fly.io dashboard if you no longer want the organization to hold that authorization.
