# Build a layer

How the build session builds one layer, so each commit is focused and its docstrings match the code. For each layer in order:

1. **Check the branch before each commit.** `git branch --show-current` names the branch this layer commits on.
2. **Read every file the layer touches, whole, once, before the first edit.** List them first; read a file again only after it changed.
3. **Edit per the code rules, with their tests.**
4. **Rewrite the docstring of each unit an edit changes.** Delete it before making the edit, and write a new one after it, from the unit's code and from where the unit is used outside the tests: the old text is not a draft. Search the code outside the tests for each caller and term the new docstring names, and cut what the search does not find.
5. **Commit each chunk with its test once the run is green.** Use `<type>(<scope>): <title> (#<n>)`, or `<title>, L<k> (#<n>)` in a stack, Conventional Commits. Keep each commit to one action and, tests, documentation and snapshots aside, use ~400 lines as a soft guideline (honor user consolidation steers); a cleanup is its own commit. Say why the change was made in one sentence under the title.
6. **Publish per [branches-and-prs.md](branches-and-prs.md).**
7. **For a UI ticket, start the dev server with `--host 0.0.0.0` before the first edit.** Print its LAN URL, and show a screenshot or mock before changing a page's look.
8. **When blocked, or a fix fails twice, follow [blocked.md](blocked.md).**
