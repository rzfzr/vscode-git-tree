'use strict';
// Git Tree Explorer: a file tree in its own sidebar tab that merges the Explorer and Source Control.
// Every folder of the workspace (and so every repo in it) is browsable like the Explorer: theme file
// icons, git's colors and letters (the decorations are keyed by uri, so they show here too), files.exclude.
// On top of that, per row:
//   - hover buttons as in Source Control: Open Changes (folders) / Open File (changed files), Discard,
//     Unstage, Stage (on folders and repos: Discard All, Unstage All, Stage All); on a repo's root folder
//     also "…", Source Control's repo actions (pull, push, fetch, sync, branches, stash, ...);
//   - the repo's branch and ahead/behind next to its root folder, and as its first child a commit row
//     (Source Control's commit box): the message (the repo's own Source Control input, so the same text in
//     both places) with hover buttons ✨ generate (Copilot's command), ✓ commit and ⌄ (Amend, & Push,
//     & Sync); clicking it edits the message in VS Code's input box at the top (Enter commits, Esc keeps
//     a draft; one line, so a message's line breaks show as ¶). Committing without a message generates
//     one first, then commits, in one go. Commits run git's own commands, so smart
//     commit, hooks and branch protection behave as in Source Control. With nothing to commit the row
//     becomes Sync Changes (↓/↑) or Publish Branch;
//   - deleted files still listed (they no longer exist on disk), so they can be diffed or restored;
//   - clicking a file opens it; a changed file's last hover button, a D badge next to git's letter, opens
//     its diff as Source Control does (gitTree.openChangesOnClick makes the click itself open the diff);
//   - drag and drop as in the Explorer (see "drag and drop"): files from the computer are copied (uploaded
//     on Remote-SSH) into the folder under the pointer, which is highlighted and expands when held; rows
//     move to another folder; rows dropped on the editor open;
//   - Reveal in File Explorer in a local window, Download... in a remote one, as in the Explorer.
// The view's title bar has: "only changes" (just the changed files and the folders above them), open all
// changes, expand every folder with changes, collapse all, reveal the active file, refresh, and only when
// needed Update (a newer VS Code is offered) and Reload (an extension changed on disk), see "notice line".
// The tab's badge counts the changed files. While the window is unfocused, repos whose files changed get a
// git status every 5 s (git itself waits for focus), so the tree, Source Control and the decorations
// stay current while an agent works in the background. A file written on disk by something other than
// VS Code's own save (Claude Code, MiniMax or any other agent; git checkouts and pulls too) gets a spinning
// icon, and so do the folders above it, until gitTree.writingSeconds pass with no further write; git-ignored
// files (builds, node_modules, .venv) don't count. "Changes" are against HEAD (staged and unstaged together),
// like `git diff HEAD`. All git work goes
// through the built-in git extension (its API and commands), so Source Control, decorations and hooks
// behave as if it had been done there.
const vscode = require('vscode');
const path = require('path');

// git API Status enum (extensions/git/src/api/git.d.ts)
const S = { INDEX_ADDED: 1, INDEX_DELETED: 2, INDEX_RENAMED: 3, INDEX_COPIED: 4, DELETED: 6, UNTRACKED: 7, INTENT_TO_ADD: 9, BOTH_DELETED: 17 };
const NEW_IN_INDEX = new Set([S.INDEX_ADDED, S.INDEX_COPIED]);
const NEW_IN_TREE = new Set([S.UNTRACKED, S.INTENT_TO_ADD]);
const GENERATE = 'github.copilot.git.generateCommitMessage';

const win = process.platform === 'win32';
const key = (p) => (win ? p.toLowerCase() : p);
const under = (p, dir) => key(p) === key(dir) || key(p).startsWith(key(dir.endsWith(path.sep) ? dir : dir + path.sep));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let git;

// ---------- git status index ----------
// One entry per changed file: what HEAD had (head = uri of the HEAD version, null if the file is new),
// whether it is gone from disk, which sides (index / working tree) have changes, and for a staged
// rename the old path (extra).
function entries(repo) {
  const map = new Map();
  const get = (c) => {
    const k = key(c.uri.fsPath);
    if (!map.has(k)) map.set(k, { repo, uri: c.uri, head: c.uri, deleted: false, staged: false, unstaged: false, extra: [] });
    return map.get(k);
  };
  for (const c of repo.state.indexChanges) {
    const e = get(c);
    e.staged = true;
    if (NEW_IN_INDEX.has(c.status)) e.head = null;
    if (c.status === S.INDEX_RENAMED) { e.head = c.originalUri; e.extra.push(c.originalUri); }
    if (c.status === S.INDEX_DELETED) e.deleted = true;
  }
  for (const c of [...repo.state.mergeChanges, ...repo.state.workingTreeChanges, ...(repo.state.untrackedChanges || [])]) {
    const e = get(c);
    e.unstaged = true;
    if (NEW_IN_TREE.has(c.status) && !e.staged) e.head = null;
    if (c.status === S.DELETED || c.status === S.BOTH_DELETED) e.deleted = true;
  }
  return [...map.values()];
}

const index = { files: new Map(), dirs: new Map(), repos: new Map() };
function rebuildIndex() {
  index.files.clear(); index.dirs.clear(); index.repos.clear();
  for (const repo of git.repositories) {
    const root = repo.rootUri.fsPath;
    index.repos.set(key(root), repo);
    for (const e of entries(repo)) {
      index.files.set(key(e.uri.fsPath), e);
      for (let p = path.dirname(e.uri.fsPath); ; p = path.dirname(p)) {
        const d = index.dirs.get(key(p)) || { changed: 0, staged: 0, unstaged: 0 };
        d.changed++; if (e.staged) d.staged++; if (e.unstaged) d.unstaged++;
        index.dirs.set(key(p), d);
        if (key(p) === key(root) || path.dirname(p) === p) break;
      }
    }
  }
}
const changedAt = (n) => (n.isDir ? index.dirs.has(key(n.uri.fsPath)) : index.files.has(key(n.uri.fsPath)));

// ---------- files.exclude ----------
function globToRegExp(glob) {
  let r = '', brace = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { r += '(?:.*/)?'; i += 2; } else { r += '.*'; i += 1; }
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else if (c === '{') { r += '(?:'; brace++; }
    else if (c === '}' && brace) { r += ')'; brace--; }
    else if (c === ',' && brace) r += '|';
    else if (c === '[' && glob.indexOf(']', i) > i) { const j = glob.indexOf(']', i); r += glob.slice(i, j + 1); i = j; }
    else r += c.replace(/[.+^$()|\\\]]/g, '\\$&');
  }
  return new RegExp(`^${r}$`, win ? 'i' : '');
}
const excludeCache = new Map(); // workspace folder uri -> RegExp[]
function excluded(uri) {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) return false;
  const k = folder.uri.toString();
  if (!excludeCache.has(k)) {
    const cfg = vscode.workspace.getConfiguration('files', folder.uri).get('exclude') || {};
    excludeCache.set(k, Object.entries(cfg).filter(([, v]) => v === true).map(([g]) => globToRegExp(g)));
  }
  const rel = path.relative(folder.uri.fsPath, uri.fsPath).split(path.sep).join('/');
  return !!rel && excludeCache.get(k).some((re) => re.test(rel));
}

// ---------- files being written ----------
// A file that changes on disk without a save from VS Code (an agent at work) spins for writingSeconds after
// its last write; its folders spin while any file under them does. Candidates are batched, then kept only
// if they are files and git doesn't ignore them.
const writing = new Map(); // file key -> { uri, at }
const writingDirs = new Map(); // dir key -> number of files being written under it
const savedAt = new Map(); // file key -> time of VS Code's last save of it
let quietUntil = 0; // our own file operations (discard, rename, pull, ...) don't count
let quietOps = 0;
const writingSeconds = () => vscode.workspace.getConfiguration('gitTree').get('writingSeconds', 8);

// The node of the uri and of every folder above it up to its workspace folder, those the tree has shown.
function shownNodes(uris) {
  const out = new Set();
  for (const uri of uris) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) continue;
    for (let u = uri; ; u = vscode.Uri.joinPath(u, '..')) {
      const n = nodes.get(u.toString());
      if (n) out.add(n);
      if (key(u.fsPath) === key(folder.uri.fsPath) || path.dirname(u.fsPath) === u.fsPath) break;
    }
  }
  return [...out];
}
function rebuildWritingDirs() {
  writingDirs.clear();
  for (const { uri } of writing.values()) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (!folder) continue;
    for (let p = path.dirname(uri.fsPath); under(p, folder.uri.fsPath); p = path.dirname(p)) {
      writingDirs.set(key(p), (writingDirs.get(key(p)) || 0) + 1);
      if (key(p) === key(folder.uri.fsPath) || path.dirname(p) === p) break;
    }
  }
}
function setWriting(added, removed) {
  if (!added.length && !removed.length) return;
  rebuildWritingDirs();
  changeEmitter.fire(shownNodes([...added, ...removed]));
}

let ticker;
function tick() {
  const limit = writingSeconds() * 1000;
  const gone = [];
  for (const [k, w] of writing) if (Date.now() - w.at >= limit) { writing.delete(k); gone.push(w.uri); }
  setWriting([], gone);
  if (!writing.size) { clearInterval(ticker); ticker = undefined; }
}

const candidates = new Map(); // file key -> { uri, at }
let flushTimer;
function written(uri) {
  if (!(writingSeconds() > 0) || uri.scheme !== 'file') return;
  const k = key(uri.fsPath);
  const now = Date.now();
  if (quietOps || now < quietUntil || now - (savedAt.get(k) || 0) < 3000) return;
  if (/(^|[\\/])\.git([\\/]|$)/.test(uri.fsPath) || !vscode.workspace.getWorkspaceFolder(uri) || excluded(uri)) return;
  candidates.set(k, { uri, at: now });
  if (!flushTimer) flushTimer = setTimeout(flush, 300);
}
async function flush() {
  flushTimer = undefined;
  const batch = [...candidates.values()];
  candidates.clear();
  const files = [];
  await Promise.all(batch.map(async (c) => {
    try { if ((await vscode.workspace.fs.stat(c.uri)).type & vscode.FileType.File) files.push(c); } catch { /* gone again */ }
  }));
  const byRepoRoot = new Map(); // root key -> { repo, cs } (the API hands out a new repo object per call)
  const kept = [];
  for (const c of files) {
    const repo = git && git.getRepository(c.uri);
    if (!repo) { kept.push(c); continue; }
    const root = key(repo.rootUri.fsPath);
    if (!byRepoRoot.has(root)) byRepoRoot.set(root, { repo, cs: [] });
    byRepoRoot.get(root).cs.push(c);
  }
  for (const { repo, cs } of byRepoRoot.values()) {
    let ignored = new Set();
    try { ignored = new Set([...(await repo.checkIgnore(cs.map((c) => c.uri.fsPath)))].map(key)); } catch { /* keep them all */ }
    kept.push(...cs.filter((c) => !ignored.has(key(c.uri.fsPath))));
  }
  const added = [];
  for (const c of kept) {
    const k = key(c.uri.fsPath);
    if (!writing.has(k)) added.push(c.uri);
    writing.set(k, c);
  }
  setWriting(added, []);
  if (writing.size && !ticker) ticker = setInterval(tick, 1000);
}
function clearWriting() {
  const gone = [...writing.values()].map((w) => w.uri);
  writing.clear();
  setWriting([], gone);
}

// ---------- tree ----------
const nodes = new Map(); // uri string -> node (stable objects, so the tree keeps selection and expansion)
function node(uri, isDir, phantom) {
  const k = uri.toString();
  let n = nodes.get(k);
  if (!n) { n = { uri }; nodes.set(k, n); }
  n.isDir = isDir; n.phantom = phantom;
  return n;
}

// The commit row of a repo: its uri is the root's with a query, so fsPath (and repoAt) still give the root.
const commitNodes = new Map(); // root fsPath key -> node
function commitNode(repo) {
  const k = key(repo.rootUri.fsPath);
  if (!commitNodes.has(k)) commitNodes.set(k, { kind: 'commit', uri: repo.rootUri.with({ query: 'gitTree-commit' }), isDir: false, phantom: true });
  const n = commitNodes.get(k);
  n.repo = repo;
  return n;
}
const generating = new Map(); // root key -> promise of the message being generated
const committing = new Set(); // root keys waiting for a generated message to commit with
let canGenerate = false;
const oneLine = (msg) => msg.replace(/\r?\n/g, ' ¶ ');
const fromLine = (v) => v.replace(/ ?¶ ?/g, '\n');

function commitRow(n) {
  const repo = n.repo;
  const root = key(repo.rootUri.fsPath);
  const st = index.dirs.get(root);
  const h = repo.state.HEAD || {};
  const branch = h.name || (h.commit || '').slice(0, 7) || 'HEAD';
  let item;
  if (st) {
    const msg = repo.inputBox.value || '';
    const busy = generating.has(root);
    const what = st.staged ? `${st.staged} staged` : `all ${st.changed}`;
    item = new vscode.TreeItem(busy ? 'Generating commit message…' : oneLine(msg), vscode.TreeItemCollapsibleState.None);
    item.description = msg || busy ? what : `Message (commit on "${branch}") · ${what}`;
    item.iconPath = new vscode.ThemeIcon(busy ? 'loading~spin' : msg ? 'git-commit' : 'edit');
    item.tooltip = `${msg || (canGenerate ? 'No message yet: committing generates one.' : 'No message yet.')}\n\nClick to edit (Enter commits ${st.staged ? plural(st.staged, 'staged file') : `all ${plural(st.changed, 'change')}, nothing is staged`}).`;
    item.command = { command: 'gitTree.editMessage', title: 'Edit Commit Message', arguments: [n] };
    item.contextValue = ['commitRow', 'canCommit', canGenerate && !busy && 'canGenerate'].filter(Boolean).join(' ');
  } else if (h.name && !h.upstream) {
    item = new vscode.TreeItem('Publish Branch', vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon('cloud-upload');
    item.tooltip = `Publish ${h.name}`;
    item.command = { command: 'gitTree.git.publish', title: 'Publish Branch', arguments: [n] };
    item.contextValue = 'commitRow';
  } else {
    item = new vscode.TreeItem(`Sync Changes${h.behind ? ` ${h.behind}↓` : ''}${h.ahead ? ` ${h.ahead}↑` : ''}`, vscode.TreeItemCollapsibleState.None);
    item.iconPath = new vscode.ThemeIcon('sync');
    item.tooltip = `Pull ${h.behind || 0} and push ${h.ahead || 0} commits`;
    item.command = { command: 'gitTree.git.sync', title: 'Sync Changes', arguments: [n] };
    item.contextValue = 'commitRow';
  }
  item.id = n.uri.toString();
  return item;
}
const wantsCommitRow = (repo) => {
  const h = repo.state.HEAD || {};
  return index.dirs.has(key(repo.rootUri.fsPath)) || (h.name && !h.upstream) || h.ahead || h.behind;
};

let onlyChanges = false;
const changeEmitter = new vscode.EventEmitter();

const provider = {
  onDidChangeTreeData: changeEmitter.event,

  async getChildren(parent) {
    if (!parent) {
      const folders = vscode.workspace.workspaceFolders || [];
      if (folders.length === 1) return this.children(folders[0].uri);
      return folders.map((f) => node(f.uri, true, false));
    }
    return this.children(parent.uri);
  },

  async children(dir) {
    let list = [];
    try { list = await vscode.workspace.fs.readDirectory(dir); } catch { /* deleted or unreadable */ }
    const seen = new Set();
    let out = [];
    for (const [name, type] of list) {
      const uri = vscode.Uri.joinPath(dir, name);
      if (excluded(uri)) continue;
      seen.add(key(name));
      out.push(node(uri, (type & vscode.FileType.Directory) !== 0, false));
    }
    // Deleted files (and folders left with only deleted files) are still shown.
    for (const e of index.files.values()) {
      if (!e.deleted || key(e.uri.fsPath) === key(dir.fsPath) || !under(e.uri.fsPath, dir.fsPath)) continue;
      const rel = path.relative(dir.fsPath, e.uri.fsPath);
      const first = rel.split(path.sep)[0];
      if (seen.has(key(first))) continue;
      seen.add(key(first));
      out.push(node(vscode.Uri.joinPath(dir, first), rel.includes(path.sep), true));
    }
    if (onlyChanges) out = out.filter(changedAt);
    out.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1)
      : path.basename(a.uri.fsPath).localeCompare(path.basename(b.uri.fsPath), undefined, { numeric: true, sensitivity: 'base' })));
    const repo = index.repos.get(key(dir.fsPath));
    if (repo && wantsCommitRow(repo)) out.unshift(commitNode(repo));
    return out;
  },

  getParent(n) {
    const folders = vscode.workspace.workspaceFolders || [];
    if (n.kind === 'commit') {
      if (folders.length === 1 && key(folders[0].uri.fsPath) === key(n.repo.rootUri.fsPath)) return undefined;
      return node(n.repo.rootUri, true, false);
    }
    if (folders.some((f) => key(f.uri.fsPath) === key(n.uri.fsPath))) return undefined;
    const parent = vscode.Uri.joinPath(n.uri, '..');
    if (folders.length === 1 && key(parent.fsPath) === key(folders[0].uri.fsPath)) return undefined;
    return node(parent, true, false);
  },

  getTreeItem(n) {
    if (n.kind === 'commit') return commitRow(n);
    const k = key(n.uri.fsPath);
    const item = new vscode.TreeItem(n.uri, n.isDir ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = n.uri.toString();
    item.iconPath = n.isDir ? vscode.ThemeIcon.Folder : vscode.ThemeIcon.File;
    const ctx = [n.isDir ? 'dir' : 'file'];
    if (!n.phantom) ctx.push('exists');
    const repo = n.isDir && index.repos.get(k);
    const st = n.isDir ? index.dirs.get(k) : index.files.get(k);
    if (st) {
      ctx.push('changed');
      if (st.staged) ctx.push('hasStaged');
      if (st.unstaged) ctx.push('hasUnstaged');
    }
    const tip = [n.uri.fsPath];
    if (repo) {
      ctx.push('repo');
      if (st) ctx.push('repoDirty');
      const h = repo.state.HEAD || {};
      const sync = [h.ahead ? `↑${h.ahead}` : '', h.behind ? `↓${h.behind}` : ''].filter(Boolean).join(' ');
      item.description = [h.name || (h.commit || '').slice(0, 7) || 'no commits', sync, st ? `${st.changed}` : ''].filter(Boolean).join(' · ');
      tip.push(`Branch ${h.name || 'detached'}${h.upstream ? ` → ${h.upstream.remote}/${h.upstream.name}` : ' (no upstream)'}`
        + `${h.ahead ? `, ${h.ahead} to push` : ''}${h.behind ? `, ${h.behind} to pull` : ''}`);
    }
    if (st && n.isDir) tip.push(`${plural(st.changed, 'changed file')} (${st.staged} staged)`);
    if (st && !n.isDir) tip.push([st.deleted ? 'deleted' : !st.head ? 'new' : 'modified', st.staged && 'staged', st.unstaged && st.staged && '+ unstaged changes'].filter(Boolean).join(', '));
    if (n.phantom) item.description = item.description || 'deleted';
    const w = n.isDir ? writingDirs.get(k) : writing.get(k);
    if (w) {
      item.iconPath = new vscode.ThemeIcon('loading~spin');
      tip.push(n.isDir ? `${plural(w, 'file')} being written` : 'Being written (changed on disk, not saved from VS Code)');
    }
    item.tooltip = tip.join('\n');
    item.contextValue = ctx.join(' ');
    if (!n.isDir) {
      const diff = st && (n.phantom || vscode.workspace.getConfiguration('gitTree').get('openChangesOnClick', false));
      item.command = diff
        ? { command: 'gitTree.openDiff', title: 'Open Diff', arguments: [n] }
        : { command: 'vscode.open', title: 'Open File', arguments: [n.uri] };
    }
    return item;
  },
};

// ---------- commands ----------
let view;

// The file of the active editor tab, as the Explorer's autoReveal sees it: text editors, diffs (their right
// side, a git: side mapped to its file), images and other custom editors, notebooks. Only files of the
// workspace count.
function activeFile() {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const input = tab && tab.input;
  let uri = input && (input.modified || input.uri);
  if (!(uri instanceof vscode.Uri)) {
    const ed = vscode.window.activeTextEditor;
    uri = ed && ed.document.uri;
  }
  if (uri && uri.scheme === 'git') uri = vscode.Uri.file(uri.fsPath);
  if (!uri || uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(uri)) return undefined;
  return uri;
}
// Selects a file in the tree, expanding the folders above it. A deleted file keeps its phantom row.
function revealFile(uri, focus) {
  const e = index.files.get(key(uri.fsPath));
  return view.reveal(node(uri, false, !!(e && e.deleted)), { select: true, focus });
}
const targetsOf = (n, ns) => (ns && ns.length ? ns : n ? [n] : view ? [...view.selection] : []).filter((t) => t.kind !== 'commit');
function collect(targets) {
  const seen = new Set();
  const items = [];
  for (const t of targets) {
    for (const e of index.files.values()) {
      const k = key(e.uri.fsPath);
      if (seen.has(k) || !under(e.uri.fsPath, t.uri.fsPath)) continue;
      seen.add(k);
      items.push(e);
    }
  }
  return items;
}
function byRepo(items, pick) {
  const groups = new Map();
  for (const e of items) {
    const paths = pick(e);
    if (!paths.length) continue;
    if (!groups.has(e.repo)) groups.set(e.repo, []);
    groups.get(e.repo).push(...paths);
  }
  return groups;
}
const stagedPaths = (e) => (e.staged ? [e.uri.fsPath, ...e.extra.map((u) => u.fsPath)] : []);
const name = (uri) => path.basename(uri.fsPath);
const label = (targets) => (targets.length === 1 ? name(targets[0].uri) : plural(targets.length, 'item'));
const repoAt = (n) => n && (index.repos.get(key(n.uri.fsPath)) || git.getRepository(n.uri));

const commands = {
  refresh() { rebuildIndex(); excludeCache.clear(); changeEmitter.fire(); },
  onlyChanges() { setOnlyChanges(true); },
  allFiles() { setOnlyChanges(false); },
  async collapseAll() {
    await vscode.commands.executeCommand('gitTree.view.focus');
    await vscode.commands.executeCommand('list.collapseAll');
  },
  async revealActive() {
    const uri = activeFile();
    if (!uri) return vscode.window.showInformationMessage('No file of the workspace is open.');
    try { await revealFile(uri, true); } catch {
      vscode.window.showInformationMessage(`${name(uri)} is not in the tree${onlyChanges ? ' (showing only changes)' : ''}.`);
    }
  },
  openAllChanges() { return commands.openChanges(undefined, (vscode.workspace.workspaceFolders || []).map((f) => node(f.uri, true, false))); },
  // Expands every folder with changes under it: revealing each changed file opens the folders above it.
  async expandChanges() {
    const files = [...index.files.values()];
    if (!files.length) return vscode.window.showInformationMessage('No changes.');
    for (const e of files) await view.reveal(node(e.uri, false, e.deleted), { select: false, focus: false }).then(undefined, () => {});
  },

  async openChanges(n, ns) {
    const targets = targetsOf(n, ns);
    const items = collect(targets);
    if (!items.length) return vscode.window.showInformationMessage('No changes here.');
    if (items.length === 1 && targets.length === 1 && key(items[0].uri.fsPath) === key(targets[0].uri.fsPath)) {
      const e = items[0];
      if (!e.head) return vscode.commands.executeCommand('vscode.open', e.uri);
      const left = git.toGitUri(e.head, 'HEAD');
      if (e.deleted) return vscode.commands.executeCommand('vscode.open', left);
      return vscode.commands.executeCommand('vscode.diff', left, e.uri, `${name(e.uri)} (HEAD ↔ Working Tree)`);
    }
    const resources = items.map((e) => [e.uri, e.head ? git.toGitUri(e.head, 'HEAD') : undefined, e.deleted ? undefined : e.uri]);
    return vscode.commands.executeCommand('vscode.changes', `Changes: ${label(targets)}`, resources);
  },
  // The row's D button: the diff Source Control opens on a click (git's own git.openChange, so Index ↔
  // Working Tree while there are unstaged changes, else HEAD ↔ Index; new files open as they are).
  async openDiff(n, ns) {
    for (const t of targetsOf(n, ns)) {
      const e = !t.isDir && index.files.get(key(t.uri.fsPath));
      if (e) await vscode.commands.executeCommand('git.openChange', e.uri);
    }
  },
  openFile(n, ns) { for (const t of targetsOf(n, ns)) if (!t.isDir && !t.phantom) vscode.commands.executeCommand('vscode.open', t.uri, { preview: ns && ns.length > 1 ? false : undefined }); },
  openToSide(n) { if (n) vscode.commands.executeCommand('vscode.open', n.uri, { viewColumn: vscode.ViewColumn.Beside }); },

  async stage(n, ns) {
    for (const [repo, paths] of byRepo(collect(targetsOf(n, ns)), (e) => (e.unstaged ? [e.uri.fsPath] : []))) await repo.add(paths);
  },
  async unstage(n, ns) {
    for (const [repo, paths] of byRepo(collect(targetsOf(n, ns)), stagedPaths)) await repo.revert(paths);
  },
  // Back to HEAD: unstage, then let git restore tracked files and remove new ones (as Source Control's Discard).
  async discard(n, ns) {
    const targets = targetsOf(n, ns);
    const items = collect(targets);
    if (!items.length) return;
    const created = items.filter((e) => !e.head).length;
    const trash = vscode.workspace.getConfiguration('git').get('discardUntrackedChangesToTrash', true);
    const ok = await vscode.window.showWarningMessage(
      `Discard all changes in ${label(targets)} (${plural(items.length, 'file')})?`,
      { modal: true, detail: `${created ? `${plural(created, 'new file')} will be ${trash ? 'moved to the trash' : 'DELETED'}. ` : ''}Changes to tracked files can't be undone.` },
      'Discard',
    );
    if (ok !== 'Discard') return;
    for (const [repo, paths] of byRepo(items, stagedPaths)) await repo.revert(paths);
    // A staged rename comes back as an untracked new path plus a deleted old one: clean both.
    for (const [repo, paths] of byRepo(items, (e) => [e.uri.fsPath, ...e.extra.map((u) => u.fsPath)])) {
      await repo.status();
      await repo.clean(paths);
    }
  },
  commit(n) { return commands.editMessage(n); },

  // Source Control's commit box, in VS Code's input box: typing updates the repo's Source Control input
  // live (so Esc keeps a draft), Enter commits, buttons generate / commit & push / commit & sync.
  async editMessage(n) {
    const repo = repoAt(n);
    if (!repo) return;
    const st = index.dirs.get(key(repo.rootUri.fsPath));
    const branch = (repo.state.HEAD && repo.state.HEAD.name) || 'HEAD';
    const box = vscode.window.createInputBox();
    const btn = (icon, tooltip, action) => ({ iconPath: new vscode.ThemeIcon(icon), tooltip, action });
    box.title = `Commit ${name(repo.rootUri)} (${branch})`;
    box.placeholder = `Message (Enter to commit on "${branch}"${canGenerate ? ', empty to generate it' : ''})`;
    box.prompt = st
      ? `Enter commits ${st.staged ? plural(st.staged, 'staged file') : `all ${plural(st.changed, 'change')} (nothing is staged)`}. Esc keeps the message as a draft.`
      : 'Nothing to commit. Esc keeps the message as a draft.';
    box.value = oneLine(repo.inputBox.value || '');
    box.buttons = [
      ...(canGenerate ? [btn('sparkle', 'Generate Commit Message', 'generate')] : []),
      btn('arrow-up', 'Commit & Push', 'push'),
      btn('sync', 'Commit & Sync', 'sync'),
    ];
    const run = async (action) => {
      if (!box.value.trim() && !canGenerate) { box.validationMessage = 'Enter a commit message'; return; }
      box.hide();
      await commitRepo(repo, action);
    };
    box.onDidChangeValue((v) => { repo.inputBox.value = fromLine(v); box.validationMessage = undefined; });
    box.onDidAccept(() => run('commit'));
    box.onDidTriggerButton(async (b) => {
      if (b.action !== 'generate') return run(b.action);
      box.busy = true; box.enabled = false;
      try { await generate(repo); } finally { box.busy = false; box.enabled = true; box.value = oneLine(repo.inputBox.value || ''); }
    });
    box.onDidHide(() => { box.dispose(); refreshRow(repo); });
    box.show();
  },
  async generate(n) { const repo = repoAt(n); if (repo) await generate(repo); },
  async commitNow(n) { const repo = repoAt(n); if (repo) await commitRepo(repo, 'commit'); },
  async commitAmend(n) { const repo = repoAt(n); if (repo) await commitRepo(repo, 'amend'); },
  async commitPush(n) { const repo = repoAt(n); if (repo) await commitRepo(repo, 'push'); },
  async commitSync(n) { const repo = repoAt(n); if (repo) await commitRepo(repo, 'sync'); },

  async newFile(n) { await create(n, false); },
  async newFolder(n) { await create(n, true); },
  async rename(n) {
    const t = n || (view && view.selection[0]);
    if (!t || t.phantom || t.kind) return;
    const old = name(t.uri);
    const dot = t.isDir ? -1 : old.lastIndexOf('.');
    const value = await vscode.window.showInputBox({
      title: `Rename ${old}`, value: old, valueSelection: [0, dot > 0 ? dot : old.length],
      validateInput: (v) => (!v.trim() ? 'Enter a name' : /[\\/]/.test(v) ? 'No slashes' : null),
    });
    if (!value || value === old) return;
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(t.uri, vscode.Uri.joinPath(t.uri, '..', value), { overwrite: false });
    if (!(await vscode.workspace.applyEdit(edit))) vscode.window.showErrorMessage(`Could not rename ${old}.`);
  },
  async delete(n, ns) {
    const targets = targetsOf(n, ns).filter((t) => !t.phantom);
    if (!targets.length) return;
    const ok = await vscode.window.showWarningMessage(
      `Delete ${targets.length === 1 ? `'${name(targets[0].uri)}'` : plural(targets.length, 'item')}?`,
      { modal: true, detail: 'It goes to the trash.' }, 'Delete',
    );
    if (ok !== 'Delete') return;
    for (const t of targets) await vscode.workspace.fs.delete(t.uri, { recursive: true, useTrash: true });
  },
  revealInOS(n) { if (n) vscode.commands.executeCommand('revealFileInOS', n.uri); },
  async download(n, ns) { for (const t of targetsOf(n, ns).filter((x) => !x.phantom)) if (!(await download(t))) return; },
  copyPath(n, ns) { vscode.env.clipboard.writeText(targetsOf(n, ns).map((t) => t.uri.fsPath).join('\n')); },
  copyRelativePath(n, ns) { vscode.env.clipboard.writeText(targetsOf(n, ns).map((t) => vscode.workspace.asRelativePath(t.uri, false)).join('\n')); },
};

// git's own commit commands, given the repo: they read the repo's Source Control input (our message),
// apply smart commit, hooks and branch protection, then push or sync. With an empty input git would open
// COMMIT_EDITMSG, so the message is generated first, or asked for in our input box when it can't be.
// Amend is left to git: there an empty input means the last commit's message.
async function commitRepo(repo, action) {
  if (action !== 'amend' && !(repo.inputBox.value || '').trim() && index.dirs.has(key(repo.rootUri.fsPath))) {
    if (!canGenerate) return commands.editMessage({ uri: repo.rootUri });
    if (!(await generateToCommit(repo))) return;
  }
  if (action === 'amend') await vscode.commands.executeCommand('git.commitAmend', repo.rootUri);
  else await vscode.commands.executeCommand('git.commit', repo.rootUri, action === 'push' ? 'git.push' : action === 'sync' ? 'git.sync' : null);
  refreshRow(repo);
}

// Copilot's "Generate Commit Message" (the ✨ of Source Control's input box); it writes into the repo's input.
// Asked again while it runs, it waits for the same message.
async function generate(repo) {
  const k = key(repo.rootUri.fsPath);
  if (generating.has(k)) return generating.get(k);
  const run = vscode.commands.executeCommand(GENERATE, repo.rootUri);
  generating.set(k, run);
  refreshRow(repo);
  try { await run; } finally { generating.delete(k); refreshRow(repo); }
}

// True when there is a message to commit with. A second click on commit while it generates does nothing.
async function generateToCommit(repo) {
  const k = key(repo.rootUri.fsPath);
  if (committing.has(k)) return false;
  committing.add(k);
  let why = '';
  try { await generate(repo); } catch (err) { why = ` (${(err && err.message) || err})`; } finally { committing.delete(k); }
  if ((repo.inputBox.value || '').trim()) return true;
  vscode.window.showWarningMessage(`Nothing was committed in ${name(repo.rootUri)}: no commit message was generated${why}.`, 'Write Message')
    .then((b) => { if (b) commands.editMessage({ uri: repo.rootUri }); });
  return false;
}

// ---------- download ----------
// The Explorer's "Download..." of a remote window: a save dialog on the computer, then a copy to it. The
// Explorer's own command only takes the Explorer's selection. From a remote extension host the computer's
// disk is the scheme vscode-local (VS Code turns it into the window's file:), and a save dialog that
// starts there is the system's own. Starts in the folder of the last download, else the user's Downloads.
const LAST_DOWNLOAD = 'gitTree.downloadFolder';
let memory; // the extension's globalState, kept on the computer, so shared by every remote
const onComputer = (p) => vscode.Uri.from({ scheme: 'vscode-local', path: p });

async function downloadsFolder() {
  const last = memory.get(LAST_DOWNLOAD);
  if (last) return onComputer(last);
  // Nothing tells a remote extension the computer's home folder: take the Downloads used last.
  let best;
  for (const users of ['/c:/Users', '/Users', '/home']) {
    const dirs = await vscode.workspace.fs.readDirectory(onComputer(users)).then((l) => l, () => []);
    for (const [user] of dirs) {
      const uri = onComputer(`${users}/${user}/Downloads`);
      const st = await vscode.workspace.fs.stat(uri).then((s) => s, () => null);
      if (st && (!best || st.mtime > best.mtime)) best = { uri, mtime: st.mtime };
    }
    if (best) return best.uri;
  }
  return onComputer('/');
}

// False when the user cancels the dialog.
async function download(t) {
  const to = await vscode.window.showSaveDialog({
    title: `Download ${name(t.uri)}`, saveLabel: 'Download', defaultUri: vscode.Uri.joinPath(await downloadsFolder(), name(t.uri)),
  });
  if (!to) return false;
  memory.update(LAST_DOWNLOAD, path.posix.dirname(to.path));
  // The dialog has confirmed replacing a file. A folder is never replaced: the copy would delete it first.
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Downloading ${name(t.uri)}` },
    () => vscode.workspace.fs.copy(t.uri, to, { overwrite: !t.isDir }));
  return true;
}

const lastMessage = new Map(); // root key -> input value shown, to notice edits made in Source Control
function refreshRow(repo) {
  const k = key(repo.rootUri.fsPath);
  lastMessage.set(k, repo.inputBox.value);
  if (commitNodes.has(k)) changeEmitter.fire(commitNodes.get(k));
}

async function create(n, folder) {
  const t = n || (view && view.selection[0]);
  const folders = vscode.workspace.workspaceFolders || [];
  const base = t ? (t.isDir ? t.uri : vscode.Uri.joinPath(t.uri, '..')) : folders[0] && folders[0].uri;
  if (!base) return;
  const value = await vscode.window.showInputBox({
    title: `New ${folder ? 'folder' : 'file'} in ${vscode.workspace.asRelativePath(base, true)}`,
    prompt: 'a/b/c makes the folders in between',
    validateInput: (v) => (v.trim() ? null : 'Enter a name'),
  });
  if (!value) return;
  const uri = vscode.Uri.joinPath(base, ...value.split(/[\\/]+/).filter(Boolean));
  try { await vscode.workspace.fs.stat(uri); return vscode.window.showErrorMessage(`${value} already exists.`); } catch { /* free */ }
  if (folder) await vscode.workspace.fs.createDirectory(uri);
  else {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, new Uint8Array());
    await vscode.commands.executeCommand('vscode.open', uri);
  }
  commands.refresh();
  if (view) view.reveal(node(uri, folder, false), { select: true, focus: !folder }).then(undefined, () => {});
}

// Folder rows say "All" (as Source Control's group headers); same work as on a file.
commands.stageAll = commands.stage;
commands.unstageAll = commands.unstage;
commands.discardAll = commands.discard;

// The "…" menu on a repo row: git's own commands (as in Source Control's "…"), given the repo's root.
const GIT_COMMANDS = [
  'pull', 'pullRebase', 'push', 'fetch', 'sync', 'publish', 'undoCommit', 'checkout', 'branch', 'renameBranch',
  'deleteBranch', 'merge', 'rebase', 'stash', 'stashIncludeUntracked', 'stashPop', 'createTag', 'addRemote',
];
for (const c of GIT_COMMANDS) {
  commands[`git.${c}`] = async (n) => {
    const repo = repoAt(n || (view && view.selection[0]));
    if (repo) await vscode.commands.executeCommand(`git.${c}`, repo.rootUri);
  };
}

let setOnlyChanges = () => {};

// ---------- drag and drop ----------
// As in the Explorer. While something is dragged over the tab, VS Code's tree highlights the row under the
// pointer and expands a collapsed folder held there for a moment (it does that for any view with a drop
// controller). A drop lands in the folder under the pointer (a file's own folder; the commit row's repo;
// empty space: the first workspace folder):
//   - files from the computer (the OS file manager) are copied in: on Remote-SSH that uploads them, since
//     VS Code hands the extension their bytes. Folders from the computer: in a local window they are
//     copied with their contents; in a remote one VS Code gives an extension no way to read them (only
//     single files' bytes), so they are reported and left out (the Explorer can take them);
//   - rows of this tree are moved (asked first, as the Explorer does unless explorer.confirmDragAndDrop
//     is off), through a WorkspaceEdit so Undo works;
//   - files from another view of this window (the Explorer, an editor tab) are copied in.
// A name that already exists in the target asks before replacing. Rows dragged out carry their uri, so
// they open when dropped on the editor area.
const TREE_MIME = 'application/vnd.code.tree.gittree.view';

function dropDir(target) {
  if (!target) { const f = (vscode.workspace.workspaceFolders || [])[0]; return f && f.uri; }
  if (target.kind === 'commit') return target.repo.rootUri;
  return target.isDir && !target.phantom ? target.uri : vscode.Uri.joinPath(target.uri, '..');
}
async function statOf(uri) {
  try { return await vscode.workspace.fs.stat(uri); } catch { return undefined; }
}
// The names among plan[].dst that exist already: asks once for all of them. Returns the set of plan entries
// to leave out, or undefined when cancelled.
async function askReplace(dir, plan) {
  const clash = [];
  for (const p of plan) if (await statOf(p.dst)) clash.push(p);
  if (!clash.length) return new Set();
  const one = clash.length === 1;
  const pick = await vscode.window.showWarningMessage(
    one ? `A file or folder with the name '${name(clash[0].dst)}' already exists in '${name(dir)}'. Do you want to replace it?`
      : `${clash.length} files or folders already exist in '${name(dir)}'. Do you want to replace them?`,
    { modal: true, detail: `${one ? '' : `${clash.map((p) => name(p.dst)).join(', ')}\n\n`}This action is irreversible!` },
    'Replace', ...(one && plan.length === 1 ? [] : ['Skip Existing']),
  );
  if (pick === 'Replace') return new Set();
  if (pick === 'Skip Existing') return new Set(clash);
  return undefined;
}
async function revealAll(uris) {
  changeEmitter.fire();
  for (const [i, u] of uris.entries()) {
    const st = await statOf(u);
    if (st) await view.reveal(node(u, (st.type & vscode.FileType.Directory) !== 0, false), { select: i === 0, focus: false }).then(undefined, () => {});
  }
}
async function quietly(fn) {
  quietOps++;
  try { return await fn(); } finally { quietOps--; quietUntil = Date.now() + 2000; }
}

async function moveInto(dir, ns) {
  const items = ns.filter((n) => n && !n.kind && !n.phantom && n.uri &&
    key(path.dirname(n.uri.fsPath)) !== key(dir.fsPath) && !under(dir.fsPath, n.uri.fsPath));
  if (!items.length) return;
  const cfg = vscode.workspace.getConfiguration('explorer');
  if (cfg.get('confirmDragAndDrop', true)) {
    const what = items.length === 1 ? `'${name(items[0].uri)}'` : plural(items.length, 'item');
    const pick = await vscode.window.showWarningMessage(`Are you sure you want to move ${what} into '${name(dir)}'?`,
      { modal: true, detail: items.length > 1 ? items.map((n) => name(n.uri)).join(', ') : undefined }, 'Move', 'Move, Don\'t Ask Again');
    if (!pick) return;
    if (pick !== 'Move') await cfg.update('confirmDragAndDrop', false, vscode.ConfigurationTarget.Global);
  }
  const plan = items.map((n) => ({ src: n.uri, dst: vscode.Uri.joinPath(dir, name(n.uri)) }));
  const skip = await askReplace(dir, plan);
  if (!skip) return;
  const todo = plan.filter((p) => !skip.has(p));
  const edit = new vscode.WorkspaceEdit();
  for (const p of todo) edit.renameFile(p.src, p.dst, { overwrite: true });
  if (!(await quietly(() => vscode.workspace.applyEdit(edit)))) return vscode.window.showErrorMessage(`Could not move to ${name(dir)}.`);
  await revealAll(todo.map((p) => p.dst));
}

// Files (and in a local window folders) from the computer.
async function upload(dir, files, localUris) {
  const local = !vscode.env.remoteName && dir.scheme === 'file';
  const plan = files.map((f, i) => ({ f, src: local ? localUris[i] : undefined, dst: vscode.Uri.joinPath(dir, path.basename(f.name)) }));
  const skip = await askReplace(dir, plan);
  if (!skip) return;
  const done = [], failed = [];
  await vscode.window.withProgress({ location: { viewId: 'gitTree.view' }, title: 'Uploading' }, () => quietly(async () => {
    for (const p of plan) {
      if (skip.has(p)) continue;
      try {
        if (p.src) await vscode.workspace.fs.copy(p.src, p.dst, { overwrite: true });
        else await vscode.workspace.fs.writeFile(p.dst, await p.f.data());
        done.push(p.dst);
      } catch { failed.push(p.f.name); }
    }
  }));
  if (failed.length) {
    vscode.window.showWarningMessage(`Could not copy ${failed.join(', ')} into '${name(dir)}'.`, {
      detail: local ? undefined : 'In a remote window VS Code gives an extension the bytes of dropped files but not the contents of dropped folders. Drop folders on the Explorer, or drop the files inside them.',
    });
  }
  await revealAll(done);
}

// Resources dragged from another view of this window (Explorer, editor tabs): copied in.
async function copyInto(dir, uris) {
  const plan = uris.filter((u) => u.scheme === dir.scheme && u.authority === dir.authority && key(path.dirname(u.fsPath)) !== key(dir.fsPath) && !under(dir.fsPath, u.fsPath))
    .map((u) => ({ src: u, dst: vscode.Uri.joinPath(dir, name(u)) }));
  if (!plan.length) return;
  const skip = await askReplace(dir, plan);
  if (!skip) return;
  const todo = plan.filter((p) => !skip.has(p));
  await quietly(async () => { for (const p of todo) await vscode.workspace.fs.copy(p.src, p.dst, { overwrite: true }); });
  await revealAll(todo.map((p) => p.dst));
}

const dragAndDrop = {
  // No handleDrag: VS Code itself puts each dragged row's resourceUri on the drag, as the Explorer does.
  dropMimeTypes: [TREE_MIME, 'files', 'text/uri-list'],
  dragMimeTypes: [],
  async handleDrop(target, dt, token) {
    const dir = dropDir(target);
    if (!dir || token.isCancellationRequested) return;
    try {
      const own = dt.get(TREE_MIME);
      if (own) return await moveInto(dir, own.value || []);
      const uriItem = dt.get('text/uri-list');
      const uris = uriItem ? (await uriItem.asString()).split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => vscode.Uri.parse(l)) : [];
      const files = [];
      dt.forEach((item) => { const f = item.asFile(); if (f && !files.includes(f)) files.push(f); });
      if (files.length) {
        // The computer's paths (used only in a local window): each file's own uri, else the uri list,
        // which VS Code builds from the same files in the same order.
        const listed = uris.filter((u) => u.scheme === 'file');
        return await upload(dir, files, files.map((f, i) => (f.uri && f.uri.scheme === 'file' ? f.uri
          : listed.length === files.length ? listed[i] : undefined)));
      }
      if (uris.length) await copyInto(dir, uris);
    } catch (err) {
      vscode.window.showErrorMessage(`Git Tree Explorer: ${(err && err.message) || err}`);
    }
  },
};

// ---------- notice line ----------
// A message above the tree that shows only while something waits for a restart, with matching buttons in
// the title bar, for people who keep this tab open instead of the Extensions view:
//   - an editor update: VS Code's update service (product.json's updateUrl and quality, the running commit)
//     offers a newer version. Checked at start and every 4 h; not where update.mode is "none" or product.json
//     has no updateUrl (code-server). Its button runs Restart to Update, Install, Download and Check for
//     Updates in that order: VS Code ignores each one outside its own state (updateState), which an extension
//     can't read, so whichever applies does its step and VS Code shows its own progress.
//   - extensions to reload: one this extension host runs at a version other than the one installed now,
//     because its package.json on disk says so (a linked folder that git updated, like this one) or because
//     extensions.json lists it in another folder at a newer version (the marketplace installed an update
//     next to it). Checked when extensions change, when the window gets focus and every minute while it has
//     it. Its button reloads the window.
const fs = require('fs');
const https = require('https');
const notice = { update: null, stale: [] };

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return undefined; }
}
function realKey(p) {
  try { return key(fs.realpathSync(p)); } catch { return key(path.resolve(p)); }
}
const extLabel = (x, version) => {
  const d = x.packageJSON.displayName;
  return `${d && !d.startsWith('%') ? d : x.packageJSON.name || x.id} ${version}`;
};
// > 0 when version a is newer than b (numeric parts; "1.2.10" > "1.2.9").
function compareVersions(a, b) {
  const pa = String(a).split(/[.-]/), pb = String(b).split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = parseInt(pa[i], 10) || 0, y = parseInt(pb[i], 10) || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function staleExtensions() {
  const appRoot = vscode.env.appRoot;
  const ours = vscode.extensions.all.filter((x) => !(appRoot && under(x.extensionPath, appRoot)));
  const out = new Map(); // id -> label of the version waiting
  const dirs = new Set();
  for (const x of ours) {
    dirs.add(path.dirname(x.extensionPath));
    const disk = readJson(path.join(x.extensionPath, 'package.json'));
    if (disk && disk.version && disk.version !== x.packageJSON.version) out.set(x.id.toLowerCase(), extLabel(x, disk.version));
  }
  for (const dir of dirs) {
    const list = readJson(path.join(dir, 'extensions.json'));
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      const id = e && e.identifier && e.identifier.id;
      const x = id && e.version && vscode.extensions.getExtension(id);
      // Only a newer version: the list can also keep the entry of an older one it replaced.
      if (!x || out.has(id.toLowerCase()) || compareVersions(e.version, x.packageJSON.version) <= 0) continue;
      // A linked folder keeps the version it was registered with: only another folder means an update.
      const loc = e.relativeLocation ? path.join(dir, e.relativeLocation)
        : e.location && e.location.path ? vscode.Uri.from({ scheme: 'file', path: e.location.path }).fsPath : null;
      if (loc && realKey(loc) !== realKey(x.extensionPath)) out.set(id.toLowerCase(), extLabel(x, e.version));
    }
  }
  return [...out.values()].sort();
}

function updatePlatform() {
  if (win) return `win32-${process.arch}-user`;
  if (process.platform === 'darwin') return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin';
  return `linux-${process.arch}`; // also a Remote-SSH server: the version offered is the same on every platform
}
// Calls done(version) with the newer version offered, null when up to date, undefined when it can't tell.
function checkEditorUpdate(done) {
  const product = readJson(path.join(vscode.env.appRoot || '', 'product.json')) || {};
  if (!product.updateUrl || !product.commit || !product.quality ||
    vscode.workspace.getConfiguration('update').get('mode') === 'none') return done(null);
  const url = `${product.updateUrl}/api/update/${updatePlatform()}/${product.quality}/${product.commit}`;
  const req = https.get(url, { timeout: 15000 }, (res) => {
    if (res.statusCode === 204) { res.resume(); return done(null); }
    if (res.statusCode !== 200) { res.resume(); return done(undefined); }
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { body += c; });
    res.on('end', () => {
      let v;
      try { v = JSON.parse(body).productVersion; } catch { return done(undefined); }
      done(v && v !== vscode.version ? v : null);
    });
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => done(undefined));
}

const staleText = () => (notice.stale.length > 2 ? `${notice.stale.length} extensions changed` : notice.stale.join(', '));
function noticeText() {
  const parts = [];
  if (notice.update) parts.push(`VS Code ${notice.update} is available`);
  if (notice.stale.length) parts.push(`reload to load ${staleText()}`);
  return parts.length ? parts.join('; ') : undefined;
}
function setNotice(changes) {
  const was = JSON.stringify(notice);
  Object.assign(notice, changes);
  if (JSON.stringify(notice) === was) return;
  vscode.commands.executeCommand('setContext', 'gitTree.editorUpdate', !!notice.update);
  vscode.commands.executeCommand('setContext', 'gitTree.reloadNeeded', notice.stale.length > 0);
  if (view) view.message = noticeText();
}

commands.updateEditor = async () => {
  for (const c of ['update.restartToUpdate', 'update.install', 'update.downloadNow', 'update.checkForUpdate']) {
    await vscode.commands.executeCommand(c).then(undefined, () => {});
  }
};
commands.reloadWindow = () => vscode.commands.executeCommand('workbench.action.reloadWindow');

// ---------- activation ----------
// The tab has to exist in every window, even one where the tree can't work. Views the user dragged into it
// (Search, the Source Control graph) are saved by VS Code for all windows together, and a window that starts
// without the tab puts them back in their default place, in every other window too. Hence, in package.json:
//   - extensionKind falls back to "ui": on a remote without this extension, the computer's copy runs;
//   - Restricted Mode is supported, and vscode.git is not an extensionDependency (it is off there, which
//     would turn this extension off with it).
// In both cases git is out of reach: the view shows why (viewsWelcome), and the tree starts if git appears
// (the folder gets trusted).
async function activate(context) {
  let started = false;
  const start = async () => {
    if (started) return;
    const gitExt = vscode.extensions.getExtension('vscode.git');
    vscode.commands.executeCommand('setContext', 'gitTree.unavailable', !gitExt);
    if (!gitExt) return;
    started = true;
    await startTree(context, gitExt);
  };
  context.subscriptions.push(vscode.extensions.onDidChange(start));
  await start();
}

async function startTree(context, gitExt) {
  git = (gitExt.isActive ? gitExt.exports : await gitExt.activate()).getAPI(1);

  memory = context.globalState;
  view = vscode.window.createTreeView('gitTree.view', { treeDataProvider: provider, canSelectMany: true, dragAndDropController: dragAndDrop });
  context.subscriptions.push(view, changeEmitter);
  // ✨ shows when an installed extension contributes Copilot's command. Not getCommands(): Copilot registers
  // it only once activated, which can be after us; executeCommand activates it when needed.
  const checkGenerate = () => {
    const was = canGenerate;
    canGenerate = vscode.extensions.all.some((x) => ((x.packageJSON.contributes || {}).commands || []).some((c) => c.command === GENERATE));
    if (was !== canGenerate) changeEmitter.fire();
  };
  checkGenerate();
  context.subscriptions.push(vscode.extensions.onDidChange(checkGenerate));
  // The git API has no event for its input box: check the messages once a second while the tree is visible,
  // so text typed (or generated) in Source Control shows on the commit rows.
  const poll = setInterval(() => {
    if (!view.visible) return;
    for (const repo of git.repositories) {
      const k = key(repo.rootUri.fsPath);
      if (commitNodes.has(k) && lastMessage.get(k) !== repo.inputBox.value) refreshRow(repo);
    }
  }, 1000);
  context.subscriptions.push({ dispose: () => clearInterval(poll) });

  setOnlyChanges = (on) => {
    onlyChanges = on;
    context.workspaceState.update('gitTree.onlyChanges', on);
    vscode.commands.executeCommand('setContext', 'gitTree.onlyChanges', on);
    view.description = on ? 'only changes' : undefined;
    changeEmitter.fire();
  };

  // Commands that write files themselves: what they write isn't an agent's work, so no spinner.
  const WRITES = /^(discard|new|rename|delete|commit|git\.)/;
  for (const [cmd, fn] of Object.entries(commands)) {
    context.subscriptions.push(vscode.commands.registerCommand(`gitTree.${cmd}`, async (...a) => {
      const quiet = WRITES.test(cmd);
      if (quiet) quietOps++;
      try { await fn(...a); } catch (err) {
        vscode.window.showErrorMessage(`Git Tree Explorer: ${(err && (err.stderr || err.message)) || err}`.trim());
      } finally {
        if (quiet) { quietOps--; quietUntil = Date.now() + 2000; }
      }
    }));
  }

  // Git state and file creations/deletions refresh the tree (debounced; content edits reach it through git).
  let timer;
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      rebuildIndex();
      view.badge = index.files.size ? { value: index.files.size, tooltip: plural(index.files.size, 'changed file') } : undefined;
      changeEmitter.fire();
    }, 200);
  };
  const listeners = new Map();
  const open = (repo) => {
    const k = repo.rootUri.toString();
    if (!listeners.has(k)) listeners.set(k, repo.state.onDidChange(refresh));
    refresh();
  };
  const close = (repo) => {
    const k = repo.rootUri.toString();
    if (listeners.has(k)) { listeners.get(k).dispose(); listeners.delete(k); }
    refresh();
  };
  // git only runs its status after a file change once the window has focus (whenIdleAndFocused in its
  // repository.ts), so with VS Code in the background (an agent editing, a terminal elsewhere) Source
  // Control, the decorations and this tree all go stale. Every file event (.git/index and refs included)
  // marks its repo; while the window is unfocused, the marked repos get a status every 5 s through the
  // API, which updates their state for everyone. Focused, git's own (faster) refresh is left alone; only
  // marks older than 10 s are dropped then (git can hold its status back over 5 s), so a change made just
  // before leaving the window still counts. Marks are kept by root path, never by repo object: the API
  // returns a new object on every call, so two of them for the same repo are never equal.
  const pending = new Map(); // root key -> time of its last file event
  const mark = (uri) => {
    if (/[\\/]\.git([\\/](.*[\\/])?index\.lock|[\\/]fsmonitor--daemon([\\/].*)?)?$/.test(uri.fsPath)) return; // not a change
    const repo = git.getRepository(uri);
    if (repo) pending.set(key(repo.rootUri.fsPath), Date.now());
  };
  let syncing = false;
  const sync = setInterval(async () => {
    if (vscode.window.state.focused) {
      for (const [k, t] of pending) if (Date.now() - t > 10000) pending.delete(k);
      return;
    }
    if (syncing || !pending.size) return;
    syncing = true;
    try {
      const repos = git.repositories.filter((r) => pending.has(key(r.rootUri.fsPath)));
      pending.clear();
      for (const repo of repos) await repo.status().catch(() => {});
    } finally { syncing = false; }
  }, 5000);
  context.subscriptions.push({ dispose: () => clearInterval(sync) });

  // Select the active editor's file, as the Explorer does: when another editor becomes active while the
  // tree is visible, and when the tree becomes visible (the editor focused while it was hidden included).
  // Tab events also fire for saves and dirty marks: a file already revealed isn't revealed again then, so
  // a row the user selected by hand keeps its selection.
  let revealed;
  const autoReveal = (always) => {
    if (!view.visible || !vscode.workspace.getConfiguration('gitTree').get('autoReveal', true)) return;
    const uri = activeFile();
    const k = uri && uri.toString();
    if (!always && k === revealed) return;
    revealed = k;
    if (uri) revealFile(uri, false).then(undefined, () => {});
  };

  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  context.subscriptions.push(
    git.onDidOpenRepository(open),
    git.onDidCloseRepository(close),
    watcher, watcher.onDidCreate(refresh), watcher.onDidDelete(refresh),
    watcher.onDidCreate(mark), watcher.onDidChange(mark), watcher.onDidDelete(mark),
    watcher.onDidCreate(written), watcher.onDidChange(written),
    // VS Code's own saves (the user typing, auto save) are not an agent writing.
    vscode.workspace.onWillSaveTextDocument((e) => savedAt.set(key(e.document.uri.fsPath), Date.now())),
    vscode.workspace.onDidSaveTextDocument((d) => savedAt.set(key(d.uri.fsPath), Date.now())),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { excludeCache.clear(); refresh(); }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gitTree.writingSeconds') && !(writingSeconds() > 0)) clearWriting();
      if (e.affectsConfiguration('files.exclude')) excludeCache.clear();
      if (e.affectsConfiguration('files.exclude') || e.affectsConfiguration('gitTree')) refresh();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => autoReveal(false)),
    vscode.window.tabGroups.onDidChangeTabs(() => autoReveal(false)),
    vscode.window.tabGroups.onDidChangeTabGroups(() => autoReveal(false)),
    view.onDidChangeVisibility((e) => { if (e.visible) autoReveal(true); }),
    { dispose: () => { clearTimeout(timer); clearTimeout(flushTimer); clearInterval(ticker); listeners.forEach((l) => l.dispose()); } },
  );
  git.repositories.forEach(open);
  setOnlyChanges(context.workspaceState.get('gitTree.onlyChanges', false));
  autoReveal(true); // the tree was already open at startup
  await restoreTab(context);

  // The notice line (see "notice line"): extensions every minute while focused, the editor every 4 h.
  const checkStale = () => setNotice({ stale: staleExtensions() });
  const checkUpdate = () => checkEditorUpdate((v) => { if (v !== undefined) setNotice({ update: v }); });
  const staleTimer = setInterval(() => { if (vscode.window.state.focused) checkStale(); }, 60 * 1000);
  const updateTimer = setInterval(checkUpdate, 4 * 3600 * 1000);
  context.subscriptions.push(
    { dispose: () => { clearInterval(staleTimer); clearInterval(updateTimer); } },
    vscode.extensions.onDidChange(checkStale),
    vscode.window.onDidChangeWindowState((s) => { if (s.focused) checkStale(); }),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('update.mode')) checkUpdate(); }),
  );
  checkStale();
  checkUpdate();
}

// VS Code opens the Explorer in every new window, whatever tab was showing when the folder was last open:
// only a window reload keeps it (its layout.ts swaps any other saved sidebar container for the default one
// when the window wasn't reloaded). So the tab remembers, per folder, whether it was showing, and comes back
// on its own once the extension starts. reveal() shows it without taking the focus, which the
// workbench.view.extension.gitTree command would take from an editor or terminal already in use.
const SHOWN = 'gitTree.shown';
async function restoreTab(context) {
  context.subscriptions.push(view.onDidChangeVisibility((e) => context.workspaceState.update(SHOWN, e.visible)));
  if (view.visible) { context.workspaceState.update(SHOWN, true); return; }
  if (!context.workspaceState.get(SHOWN) || !vscode.workspace.getConfiguration('gitTree').get('restoreOnStartup', true)) return;
  const [first] = await provider.getChildren();
  if (first && !view.visible) await view.reveal(first, { select: false, focus: false }).then(undefined, () => {});
}

function deactivate() {}

module.exports = { activate, deactivate };
