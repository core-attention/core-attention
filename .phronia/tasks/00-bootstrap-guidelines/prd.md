# Bootstrap Task: Fill Project Development Guidelines

**You (the AI) are running this task. The developer does not read this file.**

The developer just ran `trellis init` on this project for the first time.
`.phronia/` now exists with empty spec scaffolding, and this bootstrap task
exists under `.phronia/tasks/`. When they want to work on it, they should start
this task from a session that provides Phronia session identity.

**Your job**: help them populate `.phronia/spec/` with the team's real
coding conventions. Every future AI session — this project's
`phronia-implement` and `phronia-check` sub-agents — auto-loads spec files
listed in per-task jsonl manifests. Empty spec = sub-agents write generic
code. Real spec = sub-agents match the team's actual patterns.

Don't dump instructions. Open with a short greeting, figure out if the repo
has any existing convention docs (CLAUDE.md, .cursorrules, etc.), and drive
the rest conversationally.

---

## Status (update the checkboxes as you complete each item)

- [ ] Fill guidelines for @core-attention/dsh
- [ ] Fill guidelines for @core-attention/cli
- [ ] Fill guidelines for @core-attention/conformance
- [ ] Fill guidelines for @core-attention/core
- [ ] Fill guidelines for @core-attention/retriever-hybrid
- [ ] Fill guidelines for @core-attention/runtime
- [ ] Add code examples

---

## Spec files to populate

### Package: @core-attention/dsh (`spec/dsh/`)

- Backend guidelines: `.phronia/spec/dsh/backend/`

- Frontend guidelines: `.phronia/spec/dsh/frontend/`

### Package: @core-attention/cli (`spec/cli/`)

- Backend guidelines: `.phronia/spec/cli/backend/`

- Frontend guidelines: `.phronia/spec/cli/frontend/`

### Package: @core-attention/conformance (`spec/conformance/`)

- Backend guidelines: `.phronia/spec/conformance/backend/`

- Frontend guidelines: `.phronia/spec/conformance/frontend/`

### Package: @core-attention/core (`spec/core/`)

- Backend guidelines: `.phronia/spec/core/backend/`

- Frontend guidelines: `.phronia/spec/core/frontend/`

### Package: @core-attention/retriever-hybrid (`spec/retriever-hybrid/`)

- Backend guidelines: `.phronia/spec/retriever-hybrid/backend/`

- Frontend guidelines: `.phronia/spec/retriever-hybrid/frontend/`

### Package: @core-attention/runtime (`spec/runtime/`)

- Backend guidelines: `.phronia/spec/runtime/backend/`

- Frontend guidelines: `.phronia/spec/runtime/frontend/`


### Thinking guides (already populated)

`.phronia/spec/guides/` contains general thinking guides pre-filled with
best practices. Customize only if something clearly doesn't fit this project.

---

## How to fill the spec

### Step 1: Import from existing convention files first (preferred)

Search the repo for existing convention docs. If any exist, read them and
extract the relevant rules into the matching `.phronia/spec/` files —
usually much faster than documenting from scratch.

| File / Directory | Tool |
|------|------|
| `CLAUDE.md` / `CLAUDE.local.md` | Claude Code |
| `AGENTS.md` | Codex / Claude Code / agent-compatible tools |
| `.cursorrules` | Cursor |
| `.cursor/rules/*.mdc` | Cursor (rules directory) |
| `.windsurfrules` | Windsurf |
| `.clinerules` | Cline |
| `.roomodes` | Roo Code |
| `.github/copilot-instructions.md` | GitHub Copilot |
| `.vscode/settings.json` → `github.copilot.chat.codeGeneration.instructions` | VS Code Copilot |
| `CONVENTIONS.md` / `.aider.conf.yml` | aider |
| `CONTRIBUTING.md` | General project conventions |
| `.editorconfig` | Editor formatting rules |

### Step 2: Analyze the codebase for anything not covered by existing docs

Scan real code to discover patterns. Before writing each spec file:
- Find 2-3 real examples of each pattern in the codebase.
- Reference real file paths (not hypothetical ones).
- Document anti-patterns the team clearly avoids.

### Step 3: Document reality, not ideals

**Critical**: write what the code *actually does*, not what it should do.
Sub-agents match the spec, so aspirational patterns that don't exist in the
codebase will cause sub-agents to write code that looks out of place.

If the team has known tech debt, document the current state — improvement
is a separate conversation, not a bootstrap concern.

---

## Quick explainer of the runtime (share when they ask "why do we need spec at all")

- Every AI coding task spawns two sub-agents: `phronia-implement` (writes
  code) and `phronia-check` (verifies quality).
- Each task has `implement.jsonl` / `check.jsonl` manifests listing which
  spec files to load.
- The platform hook auto-injects those spec files + the task's `prd.md`
  into every sub-agent prompt, so the sub-agent codes/reviews per team
  conventions without anyone pasting them manually.
- Source of truth: `.phronia/spec/`. That's why filling it well now pays
  off forever.

---

## Completion

When the developer confirms the checklist items above are done with real
examples (not placeholders), guide them to run:

```bash
python3 ./.phronia/scripts/task.py finish
python3 ./.phronia/scripts/task.py archive 00-bootstrap-guidelines
```

After archive, every new developer who joins this project will get a
`00-join-<slug>` onboarding task instead of this bootstrap task.

---

## Suggested opening line

"Welcome to Phronia! Your init just set me up to help you fill the project
spec — a one-time setup so every future AI session follows the team's
conventions instead of writing generic code. Before we start, do you have
any existing convention docs (CLAUDE.md, .cursorrules, CONTRIBUTING.md,
etc.) I can pull from, or should I scan the codebase from scratch?"
