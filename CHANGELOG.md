# Changelog

## 0.8.1

- Fixed: the tree, the badge and Source Control now update within about 5 seconds while the window is unfocused, for example when an agent or a terminal commits, pushes or edits files. The refresh was there before but never ran.
- Fixed: a change made just before leaving the window is no longer missed.

## 0.8.0

- Clicking a file opens it. A changed file has a new **D** hover button, next to git's letter, that opens its diff the way Source Control does (Index ↔ Working Tree while it has unstaged changes, else HEAD ↔ Index).
- `gitTree.openChangesOnClick` now defaults to `false`; turned on, the click opens that same diff.
- The Open File hover button is gone, since the click does that.

## 0.7.0

First Marketplace release.
