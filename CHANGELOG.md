# Changelog

## 0.11.0

- The Git Tree tab comes back in new windows. VS Code opens every new window on the Explorer, whatever tab was showing before (only a reload keeps it). If Git Tree was showing when the folder was last open, it now shows itself again once the extension starts, without taking the focus. Setting `gitTree.restoreOnStartup`, on by default.

## 0.10.0

- When the tree becomes visible it selects the active editor's file, expanding the folders above it, as the Explorer does: also a file focused while the tree was hidden.
- The active file is now also followed for images and other custom editors, notebooks and diffs (their right side), and when switching between split editor groups. Saving or typing no longer re-selects it, so a row selected by hand keeps its selection.
- **Reveal Active File** works on those editors too.

## 0.9.1

- Fixed: views dragged into the Git Tree tab (Search, the Source Control graph, ...) no longer go back to their default place in every window after one window opens without the extension, such as a remote where it is not installed or a folder in Restricted Mode. The tab now exists in those windows too, and says why the tree is empty.

## 0.9.0

- Committing without a message generates one and commits with it, in one click (also Commit & Push, Commit & Sync and Enter in the empty message box). If no message can be generated, nothing is committed. Without Copilot the message box opens, no longer `COMMIT_EDITMSG`.
- In remote windows, **Download...** replaces Reveal in File Explorer, as in the Explorer. It works on files and folders.
- Removed Reveal in Explorer View.

## 0.8.1

- Fixed: the tree, the badge and Source Control now update within about 5 seconds while the window is unfocused, for example when an agent or a terminal commits, pushes or edits files. The refresh was there before but never ran.
- Fixed: a change made just before leaving the window is no longer missed.

## 0.8.0

- Clicking a file opens it. A changed file has a new **D** hover button, next to git's letter, that opens its diff the way Source Control does (Index ↔ Working Tree while it has unstaged changes, else HEAD ↔ Index).
- `gitTree.openChangesOnClick` now defaults to `false`; turned on, the click opens that same diff.
- The Open File hover button is gone, since the click does that.

## 0.7.0

First Marketplace release.
