# Build a stack layer

Rules for building one layer of a stacked ticket cleanly.

1. Check `git branch --show-current` before each commit.
2. Read the layer's target files once before the first edit; re-read only after changes.
3. Follow existing repo patterns and code rules; rewrite docstrings of changed units from the new code and real callers (delete stale text first).
4. Commit each milestone step locally (`<type>(<scope>): <title> (#<n>)`, or `<title>, L<k> (#<n>)` in a stack, stating why under the title), running `node scripts/step-check.ts` before committing (fast format + lint), and `node scripts/step-check.ts --base <feature branch> --typecheck --test <files> --rg-zero <patterns>` at layer end on `HEAD` before publishing/merging.
5. Publish per [branches-and-prs.md](branches-and-prs.md). For UI tickets, start the dev server with `--host 0.0.0.0` before editing and print its LAN URL.
6. When blocked or a fix fails twice, automatically file a clear `needs-planning` follow-up ticket and finish the active layer/ticket cleanly as-is per [blocked.md](blocked.md).
