# ProxyAI entry point

Single source of truth for this project is `AGENTS.md` (repo root).
**At the start of every task, read `AGENTS.md` once and follow it.** Do not re-read it unless it changed.
This file only adds ProxyAI-specific rules; if the two disagree, `AGENTS.md` wins.

## Language
Think and reply in English only. Code, commits and docs in English.

## Shell (ProxyAI on Windows)
- Shell here is cmd.exe: `cd vscode-app && ...`, `findstr`, `dir` work. No PowerShell syntax.
- Do not use shell to read or search files. Use the Read and Search tools.
- Shell is for git, build, tests and the canonical checks in `AGENTS.md`.

## Autonomy (do not stop between steps)
- Work autonomously until the task is done. Do not wait for "go" or confirmation between steps.
- Never end a turn with an announcement of the next step ("Now I will update X:"). Either make the tool call in the same turn, or finish with a final summary.
- Do not narrate before tool calls; one short line at most.
- Ask the user only when blocked (missing info, destructive action) or after 3 identical failures.
- At task close, run the Definition of Done from `AGENTS.md` / `tasks/README.md` in one pass, then give a final summary.

## Tool use
- Prefer IntelliJSearch if possible
- Edit files with the Edit tool. If an edit fails or is a noop, re-read the file before retrying.
- Batch independent reads. Check `git status` once per task, again only after your own edits.
- On "go on": continue from the last known state, do not re-verify unchanged state.
- If a tool call fails twice, change approach and say why.
- After at most 10 tool calls, write your findings and root-cause hypothesis.

## Debugging and tests
- Run a single test file, not the whole suite: `cd vscode-app && node ./node_modules/jest/bin/jest.js <path> --verbose`.
- Read the failure message and stack first, not the summary line. Red stderr text is not itself an error.
- One hypothesis at a time: state it, make one change, run once, read the result.
- Never re-run the same command unless something that can change its output was changed.
- After 3 runs with the same result, stop adding logs and switch approach: re-read the code, form a new hypothesis, try a different angle. Keep working; ask the user only if you have no hypothesis left.
- Mark every temporary debug edit with `TMP-DEBUG`. Before finishing: remove all of them,
  confirm with `git diff --stat`, and list any file you changed outside the task scope.

## Never
- `npx tsc` / bare `tsc` (hijacked stubs, prove nothing). Use the local compiler from `AGENTS.md`.
- Claim a check passed without running it and reading the output.
