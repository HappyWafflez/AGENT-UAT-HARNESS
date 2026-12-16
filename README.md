# Acceptance runner

Serial browser checks for a web target you already run. The only package dependency is `playwright-core`. Point it at a Chromium-family browser that is already installed. This project does not download a browser and does not install anything else.

Scenarios are JSON. Keep target-specific selectors, accounts, and addresses outside this repository.

## Setup

```bash
npm install
```

```bash
node bin/uat.mjs --demo --browser "$BROWSER_PATH" --output /tmp/uat-demo
```

`BROWSER_PATH` is the executable on that machine. The demo serves a neutral page on `127.0.0.1`, then checks navigation, both side panels, invalid and valid forms, creating a record, assigning a member, and reading that record back after reload.

## Run a scenario

```bash
node bin/uat.mjs \
  --scenario /path/outside/this/repo/scenario.json \
  --base-url http://127.0.0.1:9 \
  --browser "$BROWSER_PATH" \
  --output /tmp/uat-out
```

The process is headless. Steps run one at a time in a new browser context that is discarded when the run ends. A passing run exits 0 and writes `report.json` plus any screenshots into `--output`. A failed assertion exits 1. Interrupt and terminate close the browser and exit 130 or 143.

| Exit | Meaning |
| --- | --- |
| 0 | Every step passed and the browser process exited |
| 1 | A step failed, startup was refused, or the browser was still running after close |
| 130 | Interrupted |
| 143 | Terminated |

The context is ephemeral: no profile is kept. On success, failure, and interrupt the runner closes the context, closes the browser, and checks that the browser process has exited. `report.json` records `browserExited`.

## Read-only and opt-in writes

`fill`, `select`, and `press` always change a form. A `click` changes the target only when that step sets `"writes": true` (use this for submit buttons). Other clicks stay available for navigation and for a control that only changes the page in the browser.

Those write steps run only when both of these are true:

- the scenario sets `"writes": true`
- the base URL host is `127.0.0.1`, `localhost`, or `::1`

A live smoke omits `"writes": true` and omits form steps. `--read-only` forces the same refusal even if the file opts in. There is no switch that allows writes against a remote host.

A refused write exits 1 before the browser fills or submits anything. The report's `handoff` object names the step and sets `patchApplied` to false. The browser never applies a patch, runs a shell command, or commits.

## Failure handoff

1. Reproduce the failure with a scenario file kept outside this repository. The run exits nonzero and leaves `report.json` and screenshots in the output directory.
2. Review a targeted patch. Do not encode that patch as a scenario step.
3. In the affected repository, check out a new branch and commit only that reviewed patch:

```bash
node bin/uat.mjs patch --apply \
  --repo /path/to/checkout \
  --patch /path/to/reviewed.diff \
  --branch fix-short-name \
  --message "Describe the fix"
```

The command refuses a dirty tree or an existing branch. It checks the patch, applies it, and commits. It does not push and does not open a pull request. On failure it resets that new branch. The JSON result includes the commit SHA, `"pushed": false`, and `"pullRequest": false`.

4. Retest the same scenario against the patched checkout.
5. Hand the report, the screenshots, and the commit SHA to the developer who opens the pull request.

## Scenario actions

Each step has `id` and `do`. Optional `detail` is copied onto that step in the report.

| Action | Fields | Notes |
| --- | --- | --- |
| `goto` | `path` | Same origin as the base URL |
| `reload` | | |
| `click` | `selector`, optional `writes` | |
| `fill` | `selector`, `text` | Write. A value of `${NAME}` is read from the environment and redacted |
| `select` | `selector`, `label` or `value` | Write |
| `press` | `selector`, `key` | Write |
| `assertText` | `selector`, `text` or `includes` or `oneOf` | |
| `assertVisible` / `assertHidden` | `selector` | |
| `assertCount` | `selector`, `count` | |
| `assertAttribute` | `selector`, `name`, `value` or `includes` or `excludes` | |
| `assertChecked` | `selector`, `checked` | |
| `assertValidation` | `selector` | The field's validation message is non-empty |
| `assertUrl` | `pathname` or `includes` | |
| `screenshot` | `file`, optional `selector`, optional `settleMs` | Viewport unless `selector` is set. `file` is a basename |
| `wait` | `ms` | At most 120000 |

`fixtures/demo/readonly.json` is a read-only pass. `fixtures/demo/expect-failure.json` is expected to exit 1. `fixtures/demo/write-blocked.json` is refused because it edits a form without opting in.

## Limits

The runner does not start, stop, or delete the target. It does not keep a signed-in profile. Screenshots and reports land only in `--output`. Put that directory outside this repository when the target is not the bundled demo.
