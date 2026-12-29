# Changesets

This repository uses [Changesets](https://github.com/changesets/changesets) to manage independent semantic versioning and changelogs for `@core-attention/core`, `@core-attention/runtime`, and `@core-attention/dsh`.

When making a user-facing change, add a changeset markdown file under `.changeset/` before releasing:

```bash
pnpm dlx @changesets/cli
```
