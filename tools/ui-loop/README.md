# Hoop Hub UI evaluation loop

This tool runs screenshot-only model participants through local Hoop Hub workflows, records their interactions, and checks outcomes independently. It is development tooling, not an app feature or a production monitoring service.

## Install

Use Node 22 or later, Google Chrome, and an authenticated Codex CLI with the selected model available:

```sh
cd tools/ui-loop
npm ci
npm test
npm run test:browser
```

The tester uses existing Codex sign-in. No API key is needed for this transport. Every inference call consumes account usage; this is not free offline execution. Model calls are uncapped as requested, but each workflow has a 24 or 28 action limit, at most 2 neutral completion continuations, and a 90 second inference timeout. Change the tester with `UI_LOOP_MODEL`; its default is `gpt-6-luna`. Usage files record actual calls and reported tokens. Dollar cost is unknown and must not be inferred from token counts or the model's name.

## Prepare two isolated builds

Keep a baseline source checkout and a candidate source checkout. Each needs its own dependencies and its own fresh, disposable SQLite database. Do not point these synthetic identities or fixture routes at the production deployment or a database containing real users. Live NBA and PBPStats queries stay disabled for these experiments.

For the baseline, run from its `apps/web` directory:

```sh
export HOOP_HUB_AUTH_MODE=local
export HOOP_HUB_UI_FIXTURES=1
export HOOP_HUB_ENABLE_LIVE_NBA=0
export HOOP_HUB_ENABLE_LIVE_PBPSTATS=0
export HOOP_HUB_DB_PATH="$(mktemp -d)/baseline.sqlite"
bun run dev --host 127.0.0.1 --port 4810 --strictPort
```

Use separate environment variables in a second terminal for the candidate. Create another database using `mktemp -d` and run the candidate on port 4811. The runner deliberately rejects other origins, including `https://tryhoophub.duckdns.org`.

Wait for initial compilation and browser hydration before interpreting an unavailable control as a usability finding. The runner performs a health preflight and waits for the app's main area. Startup, fixture, provider, and browser transport failures remain infrastructure failures, not product failures.

## Evaluate, refine, evaluate again

Run the baseline from this tool's directory:

```sh
HOOP_HUB_SOURCE_ROOT=/absolute/path/to/baseline-checkout \
UI_LOOP_OUTPUT_DIR=/tmp/hoop-hub-evidence \
npm run eval:hoop-hub -- baseline http://127.0.0.1:4810 baseline-desktop1 1
```

Inspect screenshots, actions, selected dropdown options, false completion claims, blocked writes, and private outcome checks. Identify a specific reproduced obstacle before proposing a change. Have the coding agent implement a focused refinement in the candidate source and run the product's ordinary regression checks. The runner never gives participants a recipe, hidden selectors, source code, or the correct next action.

Then use fresh participants and a fresh candidate database:

```sh
HOOP_HUB_SOURCE_ROOT=/absolute/path/to/candidate-checkout \
UI_LOOP_OUTPUT_DIR=/tmp/hoop-hub-evidence \
npm run eval:hoop-hub -- candidate http://127.0.0.1:4811 candidate-desktop1 1
```

Summarize matched runs and their observed control interactions:

```sh
UI_LOOP_OUTPUT_DIR=/tmp/hoop-hub-evidence \
npm run summarize:hoop-hub -- baseline-desktop1 candidate-desktop1
```

The summary is written to `evaluation-summary.json` under that evidence root. It rejects mismatched protocol/model/viewport/task settings and incomplete or infrastructurally invalid batches as comparisons. Raw attempts remain in their run directories.

Keep goals, model, viewport, action limits, and completion-continuation policy matched. `UI_LOOP_WIDTH` and `UI_LOOP_HEIGHT` set the viewport (default 1440 by 900). The workflow adapter currently uses dark mode. Light-mode visual, keyboard, contrast, and accessibility checks are separate product QA. `HOOP_HUB_TASKS` can select comma-separated task IDs; use identical subsets for matched comparisons.

Do not count a shorter failed attempt as an efficiency win. Keep per-task regressions visible. Report completion without continuation separately from completion after a neutral continuation. An unsuccessful attempt cannot disappear from results because a later run succeeds. Confirm a promising change with another fresh database, new run name, and fresh participants. Keep iterating only while evidence supports a specific useful refinement.

## What the five goals actually measure

| Goal | Independent outcome |
| --- | --- |
| `prepare-question` | The exact question draft survives a page reload. It is not submitted. |
| `reopen-research` | The expected saved research is open and its persisted turn still exists. |
| `rename-research` | The expected research title is saved through the normal API. |
| `pin-chart` | The expected chart snapshot is saved to the intended board with matching source identities. |
| `create-board-note` | The new board and its expected note are both saved. |

These local goals do not establish a successful new NBA answer, external model correctness, live-data freshness, video playback, human usability, or whole-app readiness. Five model tasks are not a human A/B study and cannot authorize automatic UI deployment. Source refinement and production deployment remain separate engineering actions with their own validation.

The first draft task sees an empty start page before synthetic research is seeded. Later goals use the opt-in `/dev/research` fixture route. Each batch permits one repeat; mutation goals cannot be repeated against pre-existing successful state. Start a new server/database and use a new run name for another batch.

## Evidence and resume protection

`UI_LOOP_OUTPUT_DIR` selects the evidence root. Without it, evidence goes under the operating system's temporary directory in `hoop-hub-ui-loop`, never into this checkout by default. Back up useful evidence elsewhere because temporary storage can be removed by the OS. Generic inspection/refinement CLI commands use the same default; an explicit output-directory argument still takes precedence.

Each run keeps a manifest, results, fixtures, screenshots, action/control telemetry, inference responses, and usage. Viewport exposure and a click are observations, not proof that someone read or understood an element. Lack of agent interaction alone is not justification to delete UI.

A resume checks the model, tasks, viewport, phase, origin, runner source, and complete app source fingerprint. The fingerprint recursively includes the source tree, static assets, build scripts, component configuration, package manifests, dependency locks, and framework configuration. Hashing sorted relative paths and bounded file contents detects nested component/theme/icon changes, file renames, and empty new files while remaining stable across equivalent checkout locations. It does not attest that a running server actually serves the source path supplied by the operator. Keep that mapping correct and freeze source while a batch runs.

This packaged version is `hoop-hub-workflows-v2-portable`. Its protocol hash differs from the earlier chat-local adapter. Do not mix future packaged runs into historical comparisons from that adapter.

## Runner boundaries

Native HTML select menus use a browser-only adapter so their original visible labels can appear in screenshots, including inside native dialogs. The participant still chooses the option; the original select and app handlers perform the change. The same adapter must run on both builds. Custom app menus use normal browser actions.

Synthetic submissions require both task-level opt-in and a matching allowed method/path. Unrelated writes are blocked and invalidate the attempt. A claimed completion must pass visible assertions and a private saved-state check. A rejected claim can receive a bounded neutral continuation, which reveals no missing field or next action.

The generic `bin/ui-loop.mjs` engine is also retained for constrained reversible refinements, and its tests use an isolated historical configuration fixture. `bin/export-source-patch.mjs` preserves the existing explicitly mapped copy-patch exporter. That exporter is tested on JSX source and does not support exporting arbitrary Svelte structural changes. The Hoop Hub source refinements are implemented and reviewed directly by the coding agent.
