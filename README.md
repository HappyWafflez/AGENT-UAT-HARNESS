# Acceptance runner

Serial browser checks for a web target you already run. The only package dependency is `playwright-core`. Point `--browser` at a Chromium-family browser that is already installed. Brave works when you pass that installed binary. This project does not download a browser and does not install anything else.

Scenarios are JSON. Keep target-specific selectors, accounts, and addresses outside this repository.

## Quick start

Use a checkout that already contains `node_modules/playwright-core`. Node 20 or newer is required. Set `BROWSER` to the installed browser executable. The run is headless unless you pass `--headed true`.

```bash
node bin/uat.mjs --demo --browser "$BROWSER" --output /tmp/uat-demo
```

The demo serves a neutral page on `127.0.0.1`, then checks navigation, both side panels, invalid and valid forms, creating a record, assigning a member, and reading that record back after reload. A pass exits 0 and writes `/tmp/uat-demo/report.json`. Confirm `browserExited` is true.

A read-only demo, with no form edits:

```bash
node bin/uat.mjs \
  --demo \
  --read-only \
  --scenario fixtures/demo/readonly.json \
  --browser "$BROWSER" \
  --output /tmp/uat-readonly
```

## Run a scenario

```bash
node bin/uat.mjs \
  --scenario /path/outside/this/repo/scenario.json \
  --base-url http://127.0.0.1:9 \
  --browser "$BROWSER" \
  --output /tmp/uat-out
```

`--demo` starts the bundled page and does not need `--base-url`. A scenario outside this repository needs `--base-url` and does not use `--demo`. `--timeout` is the per-step limit in milliseconds and defaults to 15000.

Steps run one at a time in a new browser context that is discarded when the run ends. The context opens at 1280×800. A `viewport` step changes that size for the steps after it. A passing run exits 0 and writes `report.json` plus any screenshots into `--output`. A failed assertion exits 1. Interrupt and terminate close the browser and exit 130 or 143.

## Interactions

Each step is one action. `goto` and `reload` change the page. `click` follows a link or presses a control that only changes the page in the browser. `drag` and `doubleClick` send a pointer gesture on a target that is already in view. `fill`, `select`, and `press` edit a form and are writes. A `click`, `drag`, or `doubleClick` with `"writes": true` is also a write, which is the form used for a submit button or for a gesture that changes stored data.

Read-only checks do not change the page: `assertText`, `assertVisible`, `assertHidden`, `assertCount`, `assertAttribute`, `assertChecked`, `assertValidation`, `assertUrl`, `assertMotion`, `assertWav`, `assertInView`, `assertHit`, `assertEnabled`, `assertTextBounds`, `assertNoOverlap`, `assertMinGap`, `assertConnectorClearance`, `assertOutlineClearance`, `assertCircleInside`, `assertRectInside`, `assertSvgPaintOrder`, and `assertContrast`. `viewport`, `scroll`, `wait`, and `screenshot` set the view or record it. `scroll` moves only on the vertical axis. `assertText` uses the step timeout, or `--timeout` when the step omits `timeoutMs`. A `click` returns when the control has been pressed. If a later script then changes the URL, follow the click with `wait` and `pathname` or `includes`, or with `assertUrl`. That wait is bounded by the same timeout and replaces a fixed sleep.

A `click` with `"scroll": false` sends a real pointer click at the center and does not scroll the target into view. It refuses, and does not click, unless the in-view, hit, and enabled checks would pass. Omit `scroll`, or set it to true, to keep the usual click, which may scroll on both axes.

`drag` and `doubleClick` use that same pointer path. They do not scroll. They refuse unless the target is fully in view, enabled, and the element at the press point is the target or a descendant. A drag stays inside the target box.

A native dialog is dismissed by default. To accept one confirm, put the exact message on that click:

```json
{ "id": "delete", "do": "click", "selector": "#delete", "writes": true, "confirm": "Delete this item?" }
```

The scenario must set `"writes": true`, and the run must be loopback. The message must match exactly. A missing confirm, a different message, a second confirm, a `prompt`, or an unexpected dialog fails the step. Read-only and remote runs refuse acceptance. There is no broad auto-accept.

`fixtures/demo/confirm-pass.json` accepts the fixture confirm and reads the deleted status. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/confirm-dismiss.json` | A confirm appears on a click that did not name `confirm` |
| `fixtures/demo/confirm-mismatch.json` | The confirm message is not the expected text |
| `fixtures/demo/confirm-missing.json` | The click expects a confirm and none appears |
| `fixtures/demo/confirm-extra.json` | A second confirm appears on the same click |
| `fixtures/demo/confirm-prompt.json` | The click opens a prompt |
| `fixtures/demo/confirm-readonly.json` | The scenario did not opt in to writes |

## Evidence

`--output` receives `report.json` and any screenshot files named by `screenshot` steps. Each step records `id`, `do`, `ok`, `ms`, and `error`. Optional `detail` on the step is copied into the report. A failed run also writes `handoff` with the step and the failure text. `browserExited` records whether the browser process was gone after close.

A `screenshot` with `selector` captures that element and may scroll it into view. A `screenshot` with `subject` checks that the subject is fully in view, then captures the viewport without scrolling. `file` is a basename inside `--output`.

## Cleanup

The runner closes the browser context, closes the browser, and stops the demo server when the run used `--demo`. It does not start, stop, or delete the target under test, and it does not keep a signed-in profile. Delete the output directory when the report and screenshots are no longer needed:

```bash
rm -rf /tmp/uat-demo /tmp/uat-readonly /tmp/uat-out /tmp/uat-pointer /tmp/uat-wait /tmp/uat-motion /tmp/uat-wav /tmp/uat-spacing /tmp/uat-connectors /tmp/uat-teardown /tmp/uat-outlines /tmp/uat-inside /tmp/uat-rect-inside /tmp/uat-paint-order /tmp/uat-svg-text /tmp/uat-confirm
```

Do not signal a browser that this run did not start. `report.json` is the record that this run's browser exited.

| Exit | Meaning |
| --- | --- |
| 0 | Every step passed and the browser process exited |
| 1 | A step failed, cleanup failed, startup was refused, or the browser was still running after close |
| 130 | Interrupted |
| 143 | Terminated |

The context is ephemeral: no profile is kept. On success, failure, and interrupt the runner closes the context, closes the browser, and checks that the browser process has exited. `report.json` records `browserExited`.

## UI cleanup

A scenario can opt in to bounded UI cleanup for a login created by that run. Cleanup uses the same disposable context, the same origin, and the same write guards. It does not read cookies, storage, or tokens, and it does not sign out by clearing a profile.

```json
{
  "writes": true,
  "steps": [
    { "id": "open", "do": "goto", "path": "/session.html" },
    { "id": "sign-in", "do": "click", "selector": "#sign-in", "writes": true }
  ],
  "cleanup": [
    { "id": "sign-out", "do": "click", "selector": "#sign-out", "writes": true },
    { "id": "signed-out", "do": "assertText", "selector": "#session", "text": "Signed out" }
  ]
}
```

`cleanup` is a list of at most 8 steps. It needs an ordinary sign-out `click` with `"writes": true` and a signed-out assertion (`assertText`, `assertVisible`, `assertHidden`, or `assertUrl`). `goto`, `reload`, and `wait` are allowed when the sign-out control is on another same-origin page. `fill`, `select`, `press`, and other actions are refused. A cleanup click is a write even if a main-step click would have been treated as navigation.

Cleanup runs after the main steps, including after a failed step, and before the context is closed. The first failure stays in `handoff`. `report.json` records a separate `cleanup` result. A cleanup failure fails the run. If cleanup cannot confirm sign-out, the browser is still closed and the remaining session is reported. Interrupt and terminate skip cleanup and still close the browser. `--read-only` and a remote host refuse cleanup writes the same way they refuse other writes.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/teardown-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-teardown
```

Set `UAT_TEARDOWN_CODE` for that fixture. The fixture page starts signed out on each load. `fixtures/demo/teardown-pass.json` signs in, then signs out. `fixtures/demo/teardown-fail.json` fails a later assertion and still signs out. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/teardown-fail.json` | A main step failed. Cleanup still signs out |
| `fixtures/demo/teardown-cleanup-fail.json` | Main steps passed, and sign-out did not leave the signed-out state |
| `fixtures/demo/teardown-write-blocked.json` | Cleanup writes without a scenario opt-in |
| `fixtures/demo/teardown-click-writes.json` | The cleanup click omitted `writes: true` |
| `fixtures/demo/teardown-fill.json` | Cleanup used `fill` |
| `fixtures/demo/teardown-off-origin.json` | Cleanup navigation left the configured origin |
| `fixtures/demo/teardown-missing-assert.json` | Cleanup omitted the signed-out assertion |
| `fixtures/demo/teardown-too-many.json` | Cleanup named more than 8 steps |

## Read-only and opt-in writes

`fill`, `select`, and `press` always change a form. A `click`, `drag`, or `doubleClick` changes the target only when that step sets `"writes": true` (use this for submit buttons, and for a drag or double-click that stores a change). Other clicks and view gestures stay available for navigation and for a control that only changes the page in the browser.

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
| `click` | `selector`, optional `writes`, optional `confirm` | `confirm` is an exact native confirm message for that one click. It requires `"writes": true` and a write-enabled loopback run |
| `drag` | `selector`, optional `from`, exactly one of `to`, `by`, or `moves`, optional `steps`, optional `writes` | No scroll. Relative `from` / `to` are fractions of the target box. `by` and delta `moves` are CSS pixels. Every point stays inside the target. The button is released if the step fails after the press |
| `doubleClick` | `selector`, optional `at`, optional `writes` | No scroll. `at` is a fraction of the target box and defaults to the center |
| `fill` | `selector`, `text` | Write. A value of `${NAME}` is read from the environment and redacted |
| `select` | `selector`, `label` or `value` | Write |
| `press` | `selector`, `key` | Write |
| `assertText` | `selector`, `text` or `includes` or `oneOf` | Polls until the text matches or the step timeout ends. The read uses that same timeout. HTML uses rendered text. SVG `text` and `tspan` use the visible label, including split `tspan` runs |
| `assertVisible` / `assertHidden` | `selector` | |
| `assertCount` | `selector`, `count` | |
| `assertAttribute` | `selector`, `name`, `value` or `includes` or `excludes` | |
| `assertChecked` | `selector`, `checked` | |
| `assertValidation` | `selector` | The field's validation message is non-empty |
| `assertUrl` | `pathname` or `includes` | Polls until the URL matches or the step timeout ends |
| `assertMotion` | `selector`, `durationMs`, `maxStep`, optional `anchor`, optional `intervalMs` | Samples the box center. With `anchor`, `maxStep` applies to the relative offset. Reports the peak step. Does not keep the sample list |
| `assertWav` | `path`, `maxDurationMs`, optional `minDurationMs`, `sampleRate`, `channels`, `bits`, `maxBytes` | Same-origin GET of captured PCM WAV bytes. Refuses redirects and cross-origin paths. Checks format, duration, and non-silence. Constant DC is not sound. Does not play, record, or keep the bytes |
| `screenshot` | `file`, optional `selector` or `subject`, optional `settleMs` | `selector` captures that element and may scroll it into view. `subject` checks it is fully in view, then captures the viewport without scrolling. `file` is a basename |
| `wait` | `ms`, or `pathname` or `includes` | `ms` sleeps for at most 120000. `pathname` or `includes` polls the URL until it matches or the step timeout ends, then waits for `domcontentloaded`. Do not combine `ms` with a URL field |
| `viewport` | `width`, `height` | Integers. Width 320–3840, height 320–2160 |
| `scroll` | `axis`, `selector` | `axis` must be `"y"`. Moves the document vertically and leaves the horizontal position unchanged |
| `assertInView` | `selector` | No scroll. The box is fully inside the viewport and not clipped by a nested overflow ancestor |
| `assertHit` | `selector` | No scroll. The element at the center is the target or a descendant |
| `assertEnabled` | `selector` | No scroll. The control is not disabled or `aria-disabled` |
| `assertTextBounds` | `selector` | No scroll. Rendered SVG text, including scaling, stays inside the viewport and every clipping ancestor |
| `assertNoOverlap` | `selector` | No scroll. Pairwise rendered boxes of those labels do not overlap |
| `assertMinGap` | `selector`, optional `other`, optional `gap` | No scroll. Pairwise rendered screen boxes of visible HTML or SVG matches stay at least `gap` CSS pixels apart. Default `gap` is 0, which refuses overlap. `other` compares two groups |
| `assertConnectorClearance` | `selector`, `labels`, optional `gap`, optional `crossings` | No scroll. Transformed SVG `line` and `polyline` segments stay clear of visible HTML or SVG labels. `crossings: true` also refuses connector crossings. Shared endpoints are allowed |
| `assertOutlineClearance` | `selector`, optional `other`, optional `gap` | No scroll. Painted SVG outlines, including stroke and screen transforms, stay at least `gap` CSS pixels apart. Default `gap` is 0, which refuses overlap. `other` compares two groups |
| `assertCircleInside` | `selector`, `polygon`, optional `inset` | No scroll. Each visible SVG circle stays inside a filled polygon with at least `inset` CSS pixels from the painted boundary. Default `inset` is 0. Strokes and transforms are included |
| `assertRectInside` | `selector`, `polygon`, optional `inset` | No scroll. Each visible SVG rect, including rounded corners, stays inside a filled polygon with at least `inset` CSS pixels from the painted boundary. Default `inset` is 0. Strokes and transforms are included |
| `assertSvgPaintOrder` | `background`, `foreground` | No scroll. Every visible background match precedes every foreground match in one SVG, including nested groups, in normal SVG paint order |
| `assertContrast` | `selector`, optional `pseudo` | No scroll. Reads text, or `::placeholder`, against the composited solid background. AA is 4.5:1, or 3:1 for large text |

`assertInView`, `assertHit`, and `assertEnabled` only read the page. They do not click, scroll, or change the hidden state. A failure names the box, the viewport, the scroll position, and the clipping ancestor or the element on top. Labels use the tag and id, including for an SVG child.

`fixtures/demo/readonly.json` is a read-only pass. `fixtures/demo/expect-failure.json` is expected to exit 1. `fixtures/demo/write-blocked.json` is refused because it edits a form without opting in.

## URL wait and text timeout

A control can start a navigation after the click returns. Wait for the next URL before the following `goto` or assertion:

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/wait-url-then-goto.json \
  --browser "$BROWSER" \
  --output /tmp/uat-wait
```

```json
{ "id": "continue", "do": "click", "selector": "#continue" }
{ "id": "landed", "do": "wait", "pathname": "/nav-home.html" }
{ "id": "next", "do": "goto", "path": "/nav-next.html" }
```

`includes` matches a substring of the full URL. `assertUrl` uses the same poll when the step is also an assertion. `fixtures/demo/wait-url.json` waits for the delayed page. `fixtures/demo/wait-url-includes.json` waits with `includes`. `fixtures/demo/text-late.json` waits for text that appears after load. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/wait-url-timeout.json` | The URL never reaches the named path before `timeoutMs` |
| `fixtures/demo/wait-url-mixed.json` | `wait` names both `ms` and `pathname` |
| `fixtures/demo/text-timeout.json` | The selector matches nothing, and the step ends at `timeoutMs` |
| `fixtures/demo/text-missing.json` | The same missing selector, bounded by `--timeout` |

## SVG text labels

`assertTextBounds` measures SVG label boxes. It does not read the label string. `assertText` is the string check. HTML matches still use rendered text, including the same trim, `includes`, and `oneOf` rules. An SVG `text` or `tspan` reads the visible characters of that node and its `tspan` descendants. Split labels join in document order, and whitespace collapses to one space. The first match is used.

The SVG read skips `title`, `desc`, and `metadata`. A selector that matches those nodes fails. Hidden or invisible SVG text fails instead of matching. Invisible means opacity 0, or no painted fill and no painted stroke. The check does not fall back to `textContent` when a read fails for another reason. A match that is neither HTML nor SVG `text` or `tspan` fails. Glyph bounds stay with `assertTextBounds`.

```json
{ "id": "label", "do": "assertText", "selector": "svg text.room", "text": "North wing" }
```

`fixtures/demo/svg-text-pass.json` passes: an HTML label, a plain SVG label, a split `tspan` label, one `tspan`, and a label whose `title` and `desc` stay unread. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/svg-text-hidden.json` | The SVG label is hidden |
| `fixtures/demo/svg-text-invisible.json` | The SVG label has no painted fill or stroke |
| `fixtures/demo/svg-text-metadata.json` | The selector matches SVG `title` metadata |
| `fixtures/demo/svg-text-mismatch.json` | The visible SVG label does not match |

## Geometry checks

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/geometry-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-geometry
```

`--demo` serves the fixture page. `--scenario` selects that file instead of the main demo. A scenario outside this repository uses `--base-url` and does not need `--demo`.

```json
{ "id": "size", "do": "viewport", "width": 1440, "height": 900 }
{ "id": "down", "do": "scroll", "axis": "y", "selector": "#section" }
{ "id": "seen", "do": "assertInView", "selector": "#save" }
{ "id": "hit", "do": "assertHit", "selector": "#save" }
{ "id": "on", "do": "assertEnabled", "selector": "#save" }
{ "id": "shot", "do": "screenshot", "file": "section.png", "subject": "#save" }
{ "id": "press", "do": "click", "selector": "#save", "scroll": false }
```

`fixtures/demo/geometry-pass.json` passes: default 1280×800, nested label, SVG child, pointer click, and unchanged scroll. `fixtures/demo/geometry-viewport.json` resizes the context. `fixtures/demo/geometry-scroll.json` starts at a horizontal offset, checks that the assertions leave it, then scrolls vertically and keeps that offset.

These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/geometry-viewport-clip.json` | Box is past the right edge of the viewport |
| `fixtures/demo/geometry-nested-clip.json` | Box is clipped horizontally inside a nested pane |
| `fixtures/demo/geometry-overlay.json` | An SVG child covers the control |
| `fixtures/demo/geometry-disabled.json` | The control has `disabled` |
| `fixtures/demo/geometry-aria-disabled.json` | The control has `aria-disabled` |
| `fixtures/demo/geometry-hidden.json` | The node is hidden and stays hidden |
| `fixtures/demo/geometry-click-refused.json` | Overlay blocks the pointer click |
| `fixtures/demo/geometry-click-disabled.json` | Disabled control blocks the pointer click |
| `fixtures/demo/geometry-screenshot-refused.json` | Subject is outside the viewport |
| `fixtures/demo/geometry-scroll-axis.json` | `axis` is not `"y"`, so nothing scrolls |

## Label bounds

`assertVisible` passes for a text node that has a box. `assertInView` on the SVG passes when that SVG's own box is on screen. Neither check measures the glyph box after scaling, so labels can overlap and paint past the SVG's hidden edge.

`assertTextBounds` maps each label's local glyph box through its screen transform. The selector can be one text node or a container; a container checks its `text` descendants. The failure names the scale, the local box, the rendered box, and the clipping ancestor. `assertNoOverlap` compares those rendered boxes pairwise. Both steps only read the page.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/labels-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-labels
```

```json
{ "id": "bounds", "do": "assertTextBounds", "selector": "svg#fit text" }
{ "id": "apart", "do": "assertNoOverlap", "selector": "svg#fit text" }
```

`fixtures/demo/labels-pass.json` is a scaled pair that stays inside the SVG and does not overlap. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/labels-clip.json` | The SVG and the text node are visible, and the scaled glyphs pass the hidden SVG edge |
| `fixtures/demo/labels-overlap.json` | Each scaled label is inside the SVG, and the rendered boxes overlap |

## Element spacing

`assertTextBounds` and `assertNoOverlap` stay the label checks. They still measure SVG text, including a container's `text` descendants, and they still use the same pass and fail fixtures.

`assertMinGap` is the generic group check. It reads each visible match as a rendered screen box in CSS pixels. HTML uses the border box after CSS transforms. SVG shapes, groups, and text use the local box mapped through the screen transform, so a scaled or rotated node is compared where it paints. Hidden matches are skipped. A selector that matches nothing, an invalid selector, a missing `other` match, fewer than two visible matches, a negative `gap`, and a non-numeric `gap` all fail. The default `gap` is 0: boxes may touch, and overlap fails. A larger `gap` is the minimum separation in CSS pixels, including a diagonal pair. The failure names the pair, the measured overlap or gap, both rendered boxes, the viewport, and the scroll position. The step does not scroll.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/spacing-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-spacing
```

```json
{ "id": "cards", "do": "assertMinGap", "selector": ".card", "gap": 8 }
{ "id": "marks", "do": "assertMinGap", "selector": "svg .mark", "other": "svg .note", "gap": 4 }
```

`fixtures/demo/spacing-pass.json` passes: HTML tiles, a scaled HTML tile, transformed SVG shapes, rotated SVG shapes, SVG groups, scaled SVG text, a mixed HTML and SVG pair, a hidden match that is skipped, two groups compared with `other`, and the existing label checks. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/spacing-overlap.json` | Two HTML tiles overlap |
| `fixtures/demo/spacing-svg-overlap.json` | Two scaled SVG shapes overlap |
| `fixtures/demo/spacing-close.json` | The HTML gap is 4px and the step needs 8px |
| `fixtures/demo/spacing-touch.json` | Touching tiles fail a 1px gap |
| `fixtures/demo/spacing-missing.json` | The selector matches nothing |
| `fixtures/demo/spacing-invalid.json` | The selector is invalid |
| `fixtures/demo/spacing-gap-bad.json` | `gap` is negative |
| `fixtures/demo/spacing-one.json` | Only one visible match remains |
| `fixtures/demo/spacing-other-missing.json` | `other` matches nothing |
| `fixtures/demo/spacing-other-invalid.json` | `other` is invalid |
| `fixtures/demo/spacing-selector-missing.json` | The step omits `selector` |

## Connector clearance

`assertMinGap` and `assertNoOverlap` compare boxes. A diagonal connector can miss a label, or miss another connector, even when those boxes overlap. `assertConnectorClearance` maps each SVG `line` or `polyline` segment through its screen transform and tests that segment against the rendered label box. A container checks its `line` and `polyline` descendants. Hidden matches are skipped. `gap` defaults to 0. `crossings: true` also fails a proper crossing. Two connectors that only meet at a shared endpoint pass. The failure names the connector, the segment index, the label or the other connector, and the measured point or distance.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/connectors-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-connectors
```

```json
{ "id": "links", "do": "assertConnectorClearance", "selector": "svg .link", "labels": ".note, svg text", "gap": 4 }
{ "id": "cross", "do": "assertConnectorClearance", "selector": "svg .link", "labels": ".note", "crossings": true }
```

`fixtures/demo/connectors-pass.json` passes: a diagonal line whose box overlaps a label but whose segment misses it, a scaled clear line, joined connectors that share an endpoint, and diagonal connectors whose boxes overlap without a crossing. Label gaps on that page still pass. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/connectors-through.json` | Label boxes stay apart, and a diagonal line passes through a label |
| `fixtures/demo/connectors-html.json` | A polyline segment passes through an HTML label |
| `fixtures/demo/connectors-cross.json` | Label boxes stay apart, and two connectors cross |
| `fixtures/demo/connectors-missing.json` | The connector selector matches nothing |
| `fixtures/demo/connectors-invalid.json` | The connector selector is invalid |
| `fixtures/demo/connectors-labels-missing.json` | The labels selector matches nothing |
| `fixtures/demo/connectors-gap-bad.json` | `gap` is negative |
| `fixtures/demo/connectors-labels-omitted.json` | The step omits `labels` |

## Painted outlines

`assertMinGap` compares fill or border boxes. `assertConnectorClearance` compares a connector centerline with a label box. Neither measure includes stroke. A stroked line can sit less than 1px from a stroked label, and a polygon can overlap a circle’s painted edge, while those checks still pass.

`assertOutlineClearance` is the opt-in painted check. It maps `circle`, `ellipse`, `rect`, `polygon`, `polyline`, `line`, and `text` through the screen transform, then expands each outline by half the screen stroke width. A `g` checks those descendants. HTML matches use the border box. Mixed sets are allowed. Hidden matches are skipped. `gap` defaults to 0: painted outlines may touch, and overlap fails. `"gap": 1` refuses a painted gap under 1px. The failure names the pair, the painted overlap or gap, and both stroke widths. The step does not scroll.

This check does not measure `path`, markers, filters, miter spikes, or square caps. An unfilled shape is treated as a painted silhouette. Ellipse outlines are sampled. A non-uniform stroke uses the larger screen scale.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/outlines-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-outlines
```

```json
{ "id": "marks", "do": "assertOutlineClearance", "selector": "svg .mark, svg circle.seat", "gap": 1 }
{ "id": "links", "do": "assertOutlineClearance", "selector": "svg .link", "other": "svg .note", "gap": 1 }
```

`fixtures/demo/outlines-pass.json` passes: separated stroked labels and lines, a circle and polygon with a clear painted gap, a scaled group, and mixed shapes. The same page still lets `assertMinGap` and `assertConnectorClearance` pass the close stroke cases. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/outlines-stroke.json` | Centerline clearance passes, and the painted stroke gap is under 1px |
| `fixtures/demo/outlines-circle.json` | Fill boxes stay apart, and a polygon overlaps the circle’s painted edge |
| `fixtures/demo/outlines-missing.json` | The selector matches nothing |
| `fixtures/demo/outlines-invalid.json` | The selector is invalid |
| `fixtures/demo/outlines-gap-bad.json` | `gap` is negative |
| `fixtures/demo/outlines-path.json` | A `path` has no outline measurement |
| `fixtures/demo/outlines-other-missing.json` | `other` matches nothing |

## Circle inside a polygon

`assertOutlineClearance` treats a circle contained in a polygon as overlap. That remains the separation check. `assertCircleInside` is the opt-in containment check. It maps each visible SVG `circle` and filled `polygon` through the screen transform, then measures the painted inset: distance from the circle center to the polygon edge, minus the circle radius, minus half of each stroke. The circle must stay inside with at least `inset` CSS pixels. Default `inset` is 0, so the painted circle may touch the painted boundary. A circle whose center or painted edge is outside fails. An unfilled polygon fails. Hidden matches are skipped. The step does not scroll.

Each circle must fit inside at least one matched polygon. A non-uniform transform samples the circle outline. This check does not measure `path` badges or miter spikes.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/inside-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-inside
```

```json
{ "id": "badge", "do": "assertCircleInside", "selector": "svg circle.mark", "polygon": "svg polygon.badge", "inset": 4 }
```

`fixtures/demo/inside-pass.json` passes: a stroked circle inside a stroked polygon, a scaled pair, a non-uniform pair, and a separate outline-clearance pair that stays apart. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/inside-outside.json` | The circle is outside the polygon |
| `fixtures/demo/inside-inset.json` | The circle is inside, and the painted inset is under 4px |
| `fixtures/demo/inside-stroke.json` | The fill circle is inside, and the painted stroke crosses the boundary |
| `fixtures/demo/inside-separation.json` | `assertOutlineClearance` still treats containment as overlap |
| `fixtures/demo/inside-fill.json` | The polygon has no fill |
| `fixtures/demo/inside-missing.json` | The circle selector matches nothing |
| `fixtures/demo/inside-polygon-missing.json` | The polygon selector matches nothing |
| `fixtures/demo/inside-inset-bad.json` | `inset` is negative |

## Rect inside a polygon

`assertInView` and a viewBox comparison can pass a plate that stays inside the viewport or the SVG box and still crosses a sloped polygon side. `assertOutlineClearance` treats a contained rect as overlap. `assertRectInside` is the opt-in containment check for that case. It uses the same `selector`, `polygon`, and optional `inset` fields as `assertCircleInside`. Default `inset` is 0. The limit is 0 to 10000 CSS pixels.

The check maps each visible SVG `rect` through the screen transform, including rotation, scale, and skew. A sharp rect uses its four mapped corners. A rounded rect samples each corner arc, so `rx` and `ry` stay in the measurement after a non-uniform transform. Painted inset is the smallest distance from that outline to the polygon boundary, minus half of each stroke. The rect must stay inside with at least `inset` CSS pixels. A rect whose fill or painted edge is outside fails, including a long plate that sits inside the viewBox and outside angled sides. An unfilled polygon fails. A match that is not a `rect` fails. Hidden matches are skipped. The step does not scroll.

Each rect must fit inside at least one matched polygon. This check does not measure `path` plates, miter spikes, or square caps. A zero-width or zero-height rect has no outline measurement.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/rect-inside-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-rect-inside
```

```json
{ "id": "plate", "do": "assertRectInside", "selector": "svg rect.plate", "polygon": "svg polygon.badge", "inset": 4 }
```

`fixtures/demo/rect-inside-pass.json` passes: a stroked rect inside a stroked polygon, a rounded rect, a rounded rect whose sharp corner would cross a chamfer, a scaled pair, a plate that fits between angled sides, and a separate outline-clearance pair that stays apart. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/rect-inside-outside.json` | The rect is outside the polygon |
| `fixtures/demo/rect-inside-inset.json` | The rect is inside, and the painted inset is under 4px |
| `fixtures/demo/rect-inside-stroke.json` | The fill rect is inside, and the painted stroke crosses the boundary |
| `fixtures/demo/rect-inside-plate.json` | A long plate stays inside the viewBox and crosses the angled sides |
| `fixtures/demo/rect-inside-separation.json` | `assertOutlineClearance` still treats containment as overlap |
| `fixtures/demo/rect-inside-fill.json` | The polygon has no fill |
| `fixtures/demo/rect-inside-missing.json` | The rect selector matches nothing |
| `fixtures/demo/rect-inside-polygon-missing.json` | The polygon selector matches nothing |
| `fixtures/demo/rect-inside-inset-bad.json` | `inset` is negative |
| `fixtures/demo/rect-inside-not-rect.json` | The selector matches a polygon |

## SVG paint order

A connector that crosses a decorative shadow can be correct when the connector is painted later. `assertOutlineClearance` and `assertConnectorClearance` still treat that crossing as a collision. They are unchanged. `assertSvgPaintOrder` is the opt-in structural check for paint order. It does not exclude any pair from those clearance checks.

The step takes `background` and `foreground` selectors. Every visible background match must precede every visible foreground match in the same SVG. Nested groups follow normal SVG paint order: earlier siblings and their descendants paint first. Hidden matches are skipped. The step does not scroll. Matches must belong to one SVG root. A selector that spans two diagrams is ambiguous and fails.

This check reads tree order. It does not read pixels, opacity, filters, masks, blending, or screenshots. A pass means the matched background nodes come before the matched foreground nodes in that SVG. It does not prove that the later shape is visible, that the earlier shape is only decorative, or that the painted result looks right. Pixel review stays a separate step. The check fails when a match is missing, when one match contains the other, when the same node is in both sets, when a match sits in `defs`, `symbol`, `clipPath`, `mask`, `pattern`, or `marker`, or when a match or ancestor up to the SVG has a `z-index` other than `auto`.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/paint-order-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-paint-order
```

```json
{ "id": "layers", "do": "assertSvgPaintOrder", "background": "svg .shadow", "foreground": "svg .link" }
```

`fixtures/demo/paint-order-pass.json` passes: a connector painted after an overlapping shadow, and the same order through nested groups. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/paint-order-invert.json` | The shadow is painted after the connector |
| `fixtures/demo/paint-order-interleave.json` | A later shadow does not precede an earlier connector |
| `fixtures/demo/paint-order-roots.json` | Matches span two SVG roots |
| `fixtures/demo/paint-order-zindex.json` | A match has `z-index` |
| `fixtures/demo/paint-order-defs.json` | A match is inside `defs` |
| `fixtures/demo/paint-order-missing.json` | The background selector matches nothing |
| `fixtures/demo/paint-order-foreground-missing.json` | The foreground selector matches nothing |
| `fixtures/demo/paint-order-same.json` | The same node is background and foreground |

## Text contrast

`assertVisible` does not read contrast. `assertContrast` is opt-in and only runs when a step asks for it. It reads the current computed color of each selected element that paints text. A container checks the elements inside it that have text of their own. `::placeholder` is a separate reading: end the selector with `::placeholder`, or set `"pseudo": "placeholder"` on an input or textarea.

Solid backgrounds are composited from the element through its ancestors, including translucent colors and opacity. The ratio uses the flattened text pixel and the flattened background pixel. Normal text needs 4.5:1. Large text needs 3:1: 24px and up, or at least 18.66px with weight 700 or more. The scenario cannot lower that bar.

An inconclusive reading fails the step. It does not report a ratio and it is not a pass. The check is inconclusive when it sees a gradient, an image, a filter, a blend mode, a backdrop filter, a mask, text filled from the background, a background that is not an opaque solid, or another element that shows through or paints over the text. A screenshot of the visible padding box, up to 120 by 48 CSS pixels from its top left, must agree with that solid pair. A color cluster is ignored when it is below the higher of 10 pixels and 8% of the sample, so glyph antialiasing does not decide the result. If the remaining pixels disagree, the step is inconclusive.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/contrast-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-contrast
```

```json
{ "id": "link", "do": "assertContrast", "selector": "a#open" }
{ "id": "button", "do": "assertContrast", "selector": "button#save" }
{ "id": "hint", "do": "assertContrast", "selector": "input#name", "pseudo": "placeholder" }
{ "id": "note", "do": "assertContrast", "selector": "textarea#note::placeholder" }
```

`fixtures/demo/contrast-pass.json` passes: link, button, entered text, placeholder, composited translucent background, 24px text, and 19px bold text. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/contrast-low.json` | Link text is below 4.5:1 |
| `fixtures/demo/contrast-button.json` | Button text is below 4.5:1 |
| `fixtures/demo/contrast-size.json` | The same gray at 16px needs 4.5:1 |
| `fixtures/demo/contrast-weight.json` | 19px text below weight 700 needs 4.5:1 |
| `fixtures/demo/contrast-placeholder.json` | Placeholder text is below 4.5:1 |
| `fixtures/demo/contrast-showing.json` | Empty field is showing its placeholder, so the value color is not measured |
| `fixtures/demo/contrast-gradient.json` | Gradient background is inconclusive |
| `fixtures/demo/contrast-image.json` | Image background is inconclusive |
| `fixtures/demo/contrast-through.json` | A gradient behind the text shows through |
| `fixtures/demo/contrast-veil.json` | Painted pixels do not match the solid background |
| `fixtures/demo/contrast-opacity.json` | Opacity is composited and the result is below 4.5:1 |
| `fixtures/demo/contrast-semi.json` | Translucent text is flattened before the ratio |
| `fixtures/demo/contrast-wash.json` | A translucent background is flattened before the ratio |
| `fixtures/demo/contrast-filter.json` | A filter is inconclusive |
| `fixtures/demo/contrast-blend.json` | A blend mode is inconclusive |
| `fixtures/demo/contrast-backdrop.json` | A backdrop filter is inconclusive |
| `fixtures/demo/contrast-open.json` | A transparent canvas is not treated as white |
| `fixtures/demo/contrast-offscreen.json` | The element is outside the viewport and is not scrolled |
| `fixtures/demo/contrast-inactive.json` | An inactive control is not measured as passing |
| `fixtures/demo/contrast-aria.json` | `aria-disabled` is not measured as passing |
| `fixtures/demo/contrast-hidden.json` | Hidden text is left unchanged |
| `fixtures/demo/contrast-pseudo.json` | `pseudo` must be `placeholder` |

The step does not scroll, click, or change the page. Put the selector on the element that paints the text. An empty field shows its placeholder, so the value color is inconclusive until the field has a value or the step targets `::placeholder`. Disabled and `aria-disabled` controls are not measured; if every match is inactive, the step fails instead of passing. A pass is only the state the page is already in. Hover, focus, and visited colors are included only when the control is already in that state.

These are outside the check: shadow DOM, iframes, text-shadow, box-shadow, outlines, generated content painted over the glyphs, and a `pointer-events: none` overlay that does not change the sampled pixels. A sample that disagrees with the composite is inconclusive, including a full-size overlay the hit test cannot see.

## Pointer gestures

`drag` and `doubleClick` read the target box, press inside it, and leave the scroll position unchanged. `from`, `to`, and `at` use fractions from 0 to 1 of that box. The press is kept one CSS pixel inside the edge. `by` is one delta in CSS pixels. `moves` is a list of deltas or of relative points, which is the form used for an orbit. `steps` interpolates each move and defaults to 8.

A drag that would leave the target is refused before the press. If the target disappears after the press, the step fails and the button is released. Mark `"writes": true` when the gesture changes stored data. A view-only drag or double-click can stay in a read-only scenario.

The gesture still refuses a target that is not fully in view, including a box clipped by the viewport or by a nested overflow ancestor. It does not scroll. Put the target fully on screen with the existing `viewport` and `scroll` steps, then confirm it with `assertInView`. Aim the selector at the fully visible box. If an inner canvas is clipped by its wrapper, target the wrapper that is fully in view.

```json
{ "id": "size", "do": "viewport", "width": 1440, "height": 1200 }
{ "id": "down", "do": "scroll", "axis": "y", "selector": "#stage" }
{ "id": "seen", "do": "assertInView", "selector": "#stage" }
{ "id": "shift", "do": "drag", "selector": "#stage", "from": { "x": 0.25, "y": 0.5 }, "by": { "dx": 80, "dy": 0 } }
{ "id": "away", "do": "click", "selector": "#viewport-readout" }
```

After a drag or double-click the pointer stays at the last point. A hover name can remain until the pointer leaves that target. Move it with an existing step: `click` another element that is already in view, such as `#viewport-readout` on the pointer fixture. `fixtures/demo/pointer-offscreen.json` still exits 1 when the target is clipped by the viewport.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/pointer-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-pointer
```

```json
{ "id": "shift", "do": "drag", "selector": "#stage", "from": { "x": 0.25, "y": 0.5 }, "by": { "dx": 80, "dy": 0 } }
{ "id": "orbit", "do": "drag", "selector": "#stage", "from": { "x": 0.5, "y": 0.5 }, "moves": [ { "dx": 36, "dy": 12 }, { "dx": 36, "dy": 12 }, { "dx": 24, "dy": 18 } ] }
{ "id": "place", "do": "drag", "selector": "#stage", "from": { "x": 0.2, "y": 0.4 }, "to": { "x": 0.8, "y": 0.6 } }
{ "id": "enlarge", "do": "doubleClick", "selector": "#stage" }
{ "id": "corner", "do": "doubleClick", "selector": "#stage", "at": { "x": 0.7, "y": 0.3 } }
```

`fixtures/demo/pointer-pass.json` passes: a delta drag, an orbit of three moves, a double-click, and an unchanged scroll. `fixtures/demo/pointer-to.json` drags to a relative point. `fixtures/demo/pointer-at.json` double-clicks at a relative point. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/pointer-overlay.json` | An overlay covers the press point |
| `fixtures/demo/pointer-disabled.json` | The target has `aria-disabled` |
| `fixtures/demo/pointer-offscreen.json` | The target is outside the viewport and is not scrolled |
| `fixtures/demo/pointer-leave.json` | The drag would leave the target |
| `fixtures/demo/pointer-release.json` | The target disappears after the press, and the button is released |
| `fixtures/demo/pointer-dbl-overlay.json` | An overlay blocks the double-click |
| `fixtures/demo/pointer-bad-fraction.json` | `from.x` is outside 0 to 1 |
| `fixtures/demo/pointer-mode.json` | The drag names none of `to`, `by`, or `moves` |
| `fixtures/demo/pointer-write-blocked.json` | A drag sets `writes` without a scenario opt-in |
| `fixtures/demo/pointer-dbl-write-blocked.json` | A double-click sets `writes` without a scenario opt-in |

## Motion samples

`assertMotion` reads element positions on a timer. It does not run scenario script. `durationMs` is 50 to 5000 and must not exceed the step timeout. `intervalMs` defaults to 50 and stays between 20 and 250. The sample count is at most 80. A missing selector or anchor fails the step, including a node that disappears mid-sample. The report keeps the peak step and the sample count in the failure text. It does not store the series.

Without `anchor`, a jump is a consecutive center step above `maxStep`. With `anchor`, the watched step is the change in the selector center minus the anchor center, so a label that travels with its mark can pass while a sudden offset change fails.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/motion-follow.json \
  --browser "$BROWSER" \
  --output /tmp/uat-motion
```

```json
{ "id": "track", "do": "assertMotion", "selector": "#label", "anchor": "#mark", "durationMs": 600, "intervalMs": 50, "maxStep": 8 }
{ "id": "plain", "do": "assertMotion", "selector": "#plain", "durationMs": 600, "intervalMs": 50, "maxStep": 12 }
```

`fixtures/demo/motion-follow.json` passes: the label stays at a fixed offset while both boxes move. `fixtures/demo/motion-continuous.json` passes: the unanchored box moves in small steps. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/motion-jump.json` | The label leaves its moving anchor in one step |
| `fixtures/demo/motion-plain-jump.json` | The unanchored box jumps |
| `fixtures/demo/motion-missing.json` | The selector matches nothing |
| `fixtures/demo/motion-vanish.json` | The selector disappears during sampling |
| `fixtures/demo/motion-limit.json` | `durationMs` is above 5000 |
| `fixtures/demo/motion-samples.json` | The sample count would exceed 80 |

## WAV bytes

`assertWav` reads a same-origin path as a stream. It does not open an audio device. `path` stays on the configured origin. A redirect is refused. The fetch uses the step timeout. `maxBytes` defaults to 262144 and cannot exceed 1048576. `maxDurationMs` is required and cannot exceed 5000. The clip must be PCM, 8-bit or 16-bit. Silence and constant DC both fail. Errors name the path problem or the measured field. They do not repeat a full URL, and the report does not keep the WAV.

```bash
node bin/uat.mjs \
  --demo \
  --scenario fixtures/demo/wav-pass.json \
  --browser "$BROWSER" \
  --output /tmp/uat-wav
```

```json
{ "id": "clip", "do": "assertWav", "path": "/wav/tone.wav", "sampleRate": 16000, "channels": 1, "bits": 16, "minDurationMs": 150, "maxDurationMs": 250 }
```

`fixtures/demo/wav-pass.json` passes: a short generated tone with the named format and duration. These fixtures are expected to exit 1:

| File | Failure |
| --- | --- |
| `fixtures/demo/wav-silence.json` | The samples are silent |
| `fixtures/demo/wav-dc.json` | The samples are constant DC |
| `fixtures/demo/wav-format.json` | The sample rate does not match |
| `fixtures/demo/wav-duration.json` | The duration is above `maxDurationMs` |
| `fixtures/demo/wav-redirect.json` | The path redirects |
| `fixtures/demo/wav-cross.json` | The path leaves the configured origin |
| `fixtures/demo/wav-bytes.json` | The body exceeds `maxBytes` |
| `fixtures/demo/wav-missing.json` | The path returns 404 |
| `fixtures/demo/wav-timeout.json` | The fetch exceeds the step timeout |

## Limits

Put `--output` outside this repository when the target is not the bundled demo. Keep accounts and addresses out of committed scenarios. A `${NAME}` value in a write step is read from the environment and redacted in the report.
