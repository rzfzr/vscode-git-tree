# <img src="media/icon.png" width="32" alt=""> Git Tree

The Explorer and Source Control in one VS Code sidebar tab: every repo in your workspace is browsable as a file tree, and you can diff, stage and commit without leaving it.

![Git Tree showing three repos, with the diff of a changed file open](images/overview.png)

Each repo has its own commit row. Click it to write the message:

![Commit message input for one of the repos](images/commit.png)

## Features

- **One tree** with your theme's file icons, git colors and `files.exclude`. Deleted files stay listed, so you can diff or restore them.
- **Hover buttons** to open changes, stage, unstage and discard, on files, folders and whole repos.
- **Repo rows** show the branch, ahead/behind and change count, with a menu for pull, push, fetch, sync, branches, stash and tags.
- **Commit row** in each repo: write the message (shared with Source Control), generate it with Copilot, commit, amend, push or sync.
- **Toolbar** at the top of the tab: show only changes, open all changes, expand changes, collapse all, reveal the active file, refresh.
- **Live activity**: files written by something other than VS Code, such as a coding agent, show a spinner. Git status keeps refreshing while the window is unfocused.
- **Drag and drop** as in the Explorer.

## Install

The extension is not on the Marketplace yet. It is plain JavaScript with no build step, so clone it straight into your extensions folder and reload VS Code:

```sh
git clone https://github.com/rzfzr/vscode-git-tree ~/.vscode/extensions/rzfzr.git-tree
```

For a Remote-SSH host, use `~/.vscode-server/extensions/rzfzr.git-tree` on that host.

### Toolbar

The toolbar uses a proposed VS Code API (`treeViewMarkdownMessage`). To enable it, add this to `~/.vscode/argv.json` and restart VS Code:

```json
"enable-proposed-api": ["rzfzr.git-tree"]
```

Without it, the same buttons appear in the view's title bar.

## Settings

| Setting | Default | Description |
|---|---|---|
| `gitTree.openChangesOnClick` | `true` | Clicking a changed file opens its diff against HEAD; off opens the file. |
| `gitTree.autoReveal` | `true` | Select the active editor's file in the tree. |
| `gitTree.writingSeconds` | `8` | How long a file written outside VS Code keeps its spinner after the last write. `0` turns it off. |

## License

[MIT](LICENSE)
