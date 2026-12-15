# Build a stack layer

Rules for building one layer of a stacked ticket cleanly.

1. Check `git branch --show-current` before each commit.
2. Read the layer's target files once before the first edit; re-read only after changes.
3. Follow existing repo patterns and code rules; rewrite docstrings of changed units from the new code and real callers (delete stale text first).
4. Commit each green chunk with its test: `<type>(<scope>): <title> (#<n>)` (or `<title>, L<k> (#<n>)` in a stack), one action per commit (~400-line soft guideline excluding tests/docs/snapshots; cleanups separate), stating why under the title.
5. Publish per [branches-and-prs.md](branches-and-prs.md). For UI tickets, start the dev server with `--host 0.0.0.0` before editing and print its LAN URL.
6. When blocked or a fix fails twice, follow [blocked.md](blocked.md).
