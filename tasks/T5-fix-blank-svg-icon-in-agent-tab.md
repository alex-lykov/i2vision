---
id: T5
title: "Fix blank SVG icon in agent tab"
type: fix
status: in-progress     # pending | in-progress | blocked | done
priority: P2
progress: 70
docs:
  - README.md#section-anchor
  - changelog.md#unreleased
tags:
  - "@task:T5"
created: 2026-10-31
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

Agent output cards render several inline SVG icons as **blank** in the webview — most visibly the copy button in the card header and the tool-call / thinking / diff section headers — while adjacent text and emoji render normally. After this fix every icon in `AgentIcons.ts` renders as a visible outline icon in every container (copy button, section headers, status chips, expand toggles), with colour driven deterministically by `currentColor`, and no emoji fallbacks left in `AgentOutputCard.getSectionIcon`.

Root cause (evidence-backed):

1. **CSS beats presentation attributes.** `resources/agent-tab.html` had exactly one `svg` selector — `.copy-card-button svg{… fill:currentColor …}`. Because any CSS declaration outranks the `fill="none"` presentation attribute on the icon markup, outline icons (stroke-only paths) inside the copy button were forced to `fill:currentColor` and painted as blank / blob-shaped. No other placement had any `svg` rule at all, so the copy button was the only place the symptom showed up reliably.
2. **Stroke colour with no guaranteed source.** All icons use `stroke="currentColor"` and `fill="none"`. Their only visible pixels are the stroke, whose colour is whatever `color` the parent resolves to. Where the parent resolves to `transparent` (unset theme variable, nested widget), the SVG is present in the DOM, correctly sized, and paints nothing — the blank-icon symptom.
3. **Missing `xmlns` on every icon string.** Every entry in `ICONS` started with `<svg width=… height=…` — no `xmlns="http://www.w3.org/2000/svg"`. Re-serialisation paths in the webview (cloneNode, insertAdjacentHTML, scroll-button rebuild) can then create a non-namespaced element that renders nothing. `webview-styles.js` already uses `xmlns`, so the working pattern was in the codebase.
4. **Inconsistent emoji fallbacks.** `getSectionIcon()` in `AgentOutputCard.ts` returned `'✏️'` for `apply`, `'❌'` for `error`, and `'•'` for the default branch — mixing platform-dependent emoji with SVG in the same slot.

## Plan

- [x] `AgentIcons.ts`: add `xmlns="http://www.w3.org/2000/svg" class="agent-icon"` to every icon via a shared `NS` constant (`@task:T5`).
- [x] `AgentIcons.ts`: add an `apply` SVG icon (pencil) so `apply` no longer relies on the ✏️ emoji (`@task:T5`).
- [x] `agent-tab.html`: drop `fill:currentColor` from `.copy-card-button svg`; add one deterministic `svg.agent-icon{ fill:none; stroke:currentColor; width:14px; height:14px; }` rule plus a child-selector pass (`path, circle, line, polyline, polygon, rect { fill:none; stroke:currentColor }`) and a `.section-icon / .tool-status-icon / .expand-toggle-icon` alignment rule (`@task:T5`).
- [x] `AgentOutputCard.ts` `getSectionIcon`: `apply` → `ICONS.apply`, `error` → `ICONS.error` (`@task:T5`).
- [x] Verify `node ./node_modules/typescript/bin/tsc --noEmit -p ./` is green.
- [ ] Manual check in the real extension host: copy button, tool-call summary, thinking summary, diff header, status chips, expand toggle all show visible icons in light and dark themes.

## Log

### [2026-10-31] — Implemented, awaiting visual verification
- `src/webview/components/AgentIcons.ts`: every icon now carries `xmlns` and `class="agent-icon"` via a shared `NS` constant; added `ICONS.apply` (pencil) to retire the ✏️ emoji — `@task:T5`
- `resources/agent-tab.html`: removed `fill:currentColor` from `.copy-card-button svg`; added `svg.agent-icon` rule (fill:none / stroke:currentColor / 14×14), a child-element pass so paths/circles/lines keep the outline semantics, and layout rules for `.section-icon`, `.tool-status-icon`, `.expand-toggle-icon` — `@task:T5`
- `src/webview/components/AgentOutputCard.ts` `getSectionIcon`: `apply` → `ICONS.apply`, `error` → `ICONS.error` — `@task:T5`
- `cd vscode-app && node ./node_modules/typescript/bin/tsc --noEmit -p ./` → green
- next: visual check in the real extension host (light + dark theme)

### [2026-10-31] — Started
- created task file via `npm run task:new` ...

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:T5` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(T5)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
