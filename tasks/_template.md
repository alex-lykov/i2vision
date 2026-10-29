---
id: TNNN
title: "Short imperative title"
type: feat              # spike | feat | fix | chore
status: pending         # pending | in-progress | blocked | done
priority: P2
progress: 0
docs:
  - README.md#section-anchor
  - changelog.md#unreleased
tags:
  - "@task:TNNN"
created: YYYY-MM-DD
commits: []              # append SHAs at close
# closed: YYYY-MM-DD     # uncomment when status: done
---

## Goal

One paragraph: what changes for the user, why it matters.

## Plan

- [ ] step 1
- [ ] step 2
- [ ] step 3

## Log

### [YYYY-MM-DD] — Started
- created task file
- planned: ...

## Definition of Done

See `tasks/README.md#definition-of-done`.

- [ ] build green
- [ ] `@task:TNNN` removed from src
- [ ] `@doc:` anchors valid
- [ ] README updated (if behaviour changed)
- [ ] changelog `(TNNN)` bullet added
- [ ] sync:check passes
- [ ] moved to `tasks/done/`
- [ ] journal.md updated
- [ ] progress.md updated
