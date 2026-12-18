# <img src="media/icon.png" width="32" alt=""> Git Tree Explorer

The Explorer and Source Control in one VS Code sidebar tab: every repo in your workspace is browsable as a file tree, and you can diff, stage and commit without leaving it.

![Git Tree Explorer showing three repos, with the diff of a changed file open](images/overview.png)

Each repo has its own commit row. Click it to write the message:

![Commit message input for one of the repos](images/commit.png)

## Features

- **One tree** with your theme's file icons, git colors and `files.exclude`. Deleted files stay listed, so you can diff or restore them.
- **Click a file to open it.** A changed file's last hover button, a **D** badge next to git's letter, opens its diff the way Source Control does: Index ↔ Working Tree while it has unstaged changes, else HEAD ↔ Index.
- **Hover buttons** to open changes, stage, unstage and discard, on files, folders and whole repos.
- **Repo rows** show the branch, ahead/behind and change count, with a menu for pull, push, fetch, sync, branches, stash and tags.
- **Commit row** in each repo: write the message (shared with Source Control), generate it with Copilot, commit, amend, push or sync. Committing without a message generates one and commits with it.
- **Title bar buttons**: show only changes, open all changes, expand changes, collapse all, reveal the active file, refresh.
- **Live activity**: files written by something other than VS Code, such as a coding agent, show a spinner. Git status keeps refreshing while the window is unfocused.
- **Drag and drop** as in the Explorer, and **Download...** in remote windows.

## Install

Install it from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=rzfzr.git-tree-explorer), search for **Git Tree Explorer** in the Extensions view, or run:

```sh
code --install-extension rzfzr.git-tree-explorer
```

It needs VS Code's built-in Git extension. The commit message generator appears when GitHub Copilot is available.

## Network use

Every 4 hours the extension asks VS Code's own update server whether a newer VS Code is available, to show an Update button. Set `update.mode` to `none` to turn that off. The extension sends no telemetry.

## Settings

| Setting | Default | Description |
|---|---|---|
| `gitTree.openChangesOnClick` | `false` | Clicking a changed file opens its diff, as in Source Control, instead of the file. |
| `gitTree.autoReveal` | `true` | Select the active editor's file in the tree. |
| `gitTree.restoreOnStartup` | `true` | VS Code opens the Explorer in every new window. If the Git Tree tab was showing when the folder was last open, it comes back once the extension starts, without taking the focus. |
| `gitTree.writingSeconds` | `8` | How long a file written outside VS Code keeps its spinner after the last write. `0` turns it off. |

## License

[MIT](LICENSE)
