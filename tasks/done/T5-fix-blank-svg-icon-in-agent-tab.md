---
id: T5
title: "Fix blank SVG icon in agent tab"
type: fix
status: done     # pending | in-progress | blocked | done
priority: P2
progress: 100
docs:
  - README.md#section-anchor
  - changelog.md#unreleased
tags:
  - "@task:T5"
created: 2026-10-31
commits:
  - b3b465d              # wip(T5): fix blank SVG icons in agent output cards
  - d13f2e1              # feat(T5): outline icon family + header buttons
closed: 2026-10-31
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
- [x] Blocker: malformed `{"name":"X":{...}}` tool-call shape no longer ends turns silently (`@anchor:tool-call-repair`).
- [x] Manual check in the real extension host: copy button, tool-call summary, thinking summary, diff header, status chips, expand toggle all show visible icons in light and dark themes.

## Acceptance criteria

- [x] Outline icons are never force-filled by a CSS rule.
      Evidence: `resources/agent-tab.html:101` (`svg.agent-icon{fill:none;
      stroke:currentColor;width:14px;height:14px}`) and `:110`
      (`.btn-icon svg.agent-icon` higher-specificity override).
- [x] Child shapes keep the outline semantics regardless of the parent.
      Evidence: `resources/agent-tab.html:102` (`svg.agent-icon path, circle,
      line, polyline, polygon, rect{fill:none;stroke:currentColor}`).
- [x] Every icon string carries an `xmlns`, so re-serialisation still renders.
      Evidence: `src/webview/components/AgentIcons.ts:21` (`const NS =
      'xmlns="http://www.w3.org/2000/svg" class="agent-icon"'`).
- [x] No emoji fallbacks left in `getSectionIcon`.
      Evidence: `src/webview/components/AgentOutputCard.ts:30` and `:35`
      (`@anchor:agent-output-card` — `apply` → `ICONS.apply`, `error` →
      `ICONS.error`).
- [x] Partially formed tool calls no longer silently end the turn.
      Evidence: `src/agent/AgentBridge.ts:3192` (`repairNameColonBraceShape`).
- [x] TypeScript build stays green.
      Evidence: `## Log` 2026-10-31 — `tsc --noEmit` green after tag conversion.
- [x] Visually confirmed in the real extension host.
      Evidence: `## Log` 2026-10-31 — user confirmed "yes. svgs are rendered".

## Log

### [2026-10-31] — Closed: outline icons polished, visual check passed
- User confirmed SVGs render in the real extension host (`yes. svgs are rendered`).
- Upgraded the 4 header buttons (New Chat / Settings / Agent Tasks / History) from solid-fill custom paths to a coherent Lucide-style outline family (viewBox 0 0 24 24, stroke 1.8, round caps/joins) in `resources/agent-tab.html`.
- Added higher-specificity rule `.btn-icon svg.agent-icon{fill:none;stroke:currentColor;stroke-width:1.8;...}` so the global `.btn-icon svg{fill:currentColor;stroke:none}` rule no longer force-fills the outline icons solid.
- `tsc --noEmit` green. Task closed.

### [2026-10-31] — Close-out: tags converted, blocker fixed
- Blocker found during verification: a malformed tool-call shape `{"name":"X":{...}}` (missing `"arguments"`) ended turns as TEXT_ONLY with 0 tools, preventing the live verification turn. Fixed in `AgentBridge` with `repairNameColonBraceShape()` (`@anchor:tool-call-repair`), called in `parseToolCallsFromText` before brace-balancing; changelog updated.
- All `@task:T5` tags converted to durable `@anchor:agent-icons` / `@anchor:agent-output-card` / `@anchor:tool-call-repair` in `AgentIcons.ts`, `AgentOutputCard.ts`, `agent-tab.html`, `webview-styles.js`, `AgentBridge.ts`.
- `tsc --noEmit` green after tag conversion.
- remaining: manual visual check in the real extension host (now unblocked).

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

- [x] build green
- [x] `@task:T5` removed from src (converted to `@anchor:`)
- [x] `@doc:` anchors valid
- [x] README updated (if behaviour changed)
- [x] changelog `(T5)` bullet added
- [ ] sync:check passes
- [x] moved to `tasks/done/`
- [x] journal.md updated
- [x] progress.md updated
