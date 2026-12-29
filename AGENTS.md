# Agent instructions

## Project runner

This project runs in the project runner: run installs, builds, tests, dev
servers and package scripts through `prun`, never directly on the Mac.

- Install: `prun bun install --frozen-lockfile`. No dependency install
  script is needed.
- The runner sets `TURBO_CACHE_DIR=.turbo/cache`, so root turbo scripts
  cache inside the checkout, worktrees included. No `--cache-dir` is needed.
- Checks: `prun bun run lint`, `prun bun run test:ts`,
  `prun bun run test '--filter=!@apps/ios'`.
  The package `lint` scripts run `biome check --write`. In the container they
  rewrite files under `packages/drizzle`, so check `git status` afterwards.
- Dev server: `prun --port 3025 bun run dev`, then open
  http://localhost:3025. Stop it with Ctrl-C on the `prun` process.
  Only port 3025 is published; render-html-worker (4025) is not reachable
  from the Mac.
- Browser tests: install Playwright's own browser once with
  `prun packages/drawing-widget/node_modules/.bin/playwright install chromium-headless-shell`
  (not `bun x playwright`, which fetches a newer version). The image ships
  Chromium's system libraries. If Puppeteer's browser is missing, run
  `prun apps/render-html-worker/node_modules/.bin/puppeteer browsers install chrome`.
- Run the Lexidraw suite through its `test` package script so each file gets
  its own process. The render worker's `test` package script configures Chrome
  for the runner's container.

No checks run in GitHub Actions. Run the ones a change touches before opening
its PR, and list the results there. For `apps/ios`, on the Mac from that folder:

- `heavy bun run test:ts` and `FUZZ_STEPS=20000 heavy bun run test`.
- `bun run test:corpus` when document loading or saving changes.
- `heavy bun run test:ui` for the editor, `test:drawing-ui` for drawings and
  `test:browser-ui` for the library, search and read aloud. The last one uses
  an iPad; set `BROWSER_UI_DEVICE` to an iPhone device type for the phone tests.

Known gaps (2026-10-26):

- `apps/ios` stays on the Mac: its `test` and UI scripts need Xcode, `swift`
  and simulators.
- `lint` fails on two existing design-token findings in
  `apps/lexidraw/src/app/settings/`.

## Production builds and releases

In each of `apps/lexidraw`, `apps/code-runner`, and `apps/render-html-worker`,
run `prun --vercel pull --prod` followed by `prun --vercel build --prod`.
The Lexidraw and render worker Vercel build commands build their workspace
dependencies as part of this sequence.
Finish one app before pulling the next because they share the checkout's
`.vercel/` directory. The Lexidraw build reads the app's production env files
from the registered main checkout through `PRUN_ENV_DIR`. If the runner build
has no `VERCEL_URL`, the build script uses the hostname from the first
`productionUrls` entry in `.delivery.json`.

Once registered, Delivery handles production releases from merged `master` using
[`.delivery.json`](.delivery.json). For each app it pulls and builds locally,
uploads with `prun --vercel deploy --prod`, and runs the production health
check. Keep Git-triggered Vercel deployments disabled.

Delivery does not release the iOS app. TestFlight builds go up only with
`~/.ai/bin/testflight` (the `testflight` skill), configured by
[`testflight.json`](testflight.json); `apps/ios/README.md` has the details.
