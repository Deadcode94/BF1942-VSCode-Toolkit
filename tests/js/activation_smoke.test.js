"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

describe("extension.js — Full Activation & Manifest Parity Smoke Test", () => {
    it("activates cleanly and registers every command, custom editor, and view declared in package.json", () => {
        const registeredCommands = new Set();
        const registeredCustomEditors = new Set();
        const registeredViews = new Set();
        const noopDisp = () => ({ dispose() {} });

        const fakeVscode = {
            ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
            TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
            DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
            StatusBarAlignment: { Left: 1, Right: 2 },
            ProgressLocation: { Notification: 15, Window: 10 },
            QuickPickItemKind: { Separator: -1 },
            ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
            CodeActionKind: { QuickFix: "quickfix" },
            FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
            FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
            ThemeIcon: class { constructor(id) { this.id = id; } },
            ThemeColor: class { constructor(id) { this.id = id; } },
            EventEmitter: class {
                constructor() { this.event = noopDisp; }
                fire() {}
                dispose() {}
            },
            Uri: {
                file: (p) => ({ scheme: "file", fsPath: p, path: p, toString: () => `file://${p}` }),
                from: (o) => ({ scheme: o.scheme, path: o.path, query: o.query, toString: () => `${o.scheme}:${o.path}?${o.query}` }),
                parse: (s) => ({ toString: () => s })
            },
            Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
            Position: class { constructor(a, b) { this.line = a; this.character = b; } },
            Diagnostic: class { constructor(r, m, s) { this.range = r; this.message = m; this.severity = s; } },
            TreeItem: class { constructor(l, s) { this.label = l; this.collapsibleState = s; } },
            MarkdownString: class { constructor(v) { this.value = v; } },
            languages: {
                createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {}, dispose() {} }),
                registerHoverProvider: noopDisp,
                registerCompletionItemProvider: noopDisp,
                registerSignatureHelpProvider: noopDisp,
                registerDefinitionProvider: noopDisp,
                registerReferenceProvider: noopDisp,
                registerDocumentSymbolProvider: noopDisp,
                registerFoldingRangeProvider: noopDisp,
                registerColorProvider: noopDisp,
                registerDocumentLinkProvider: noopDisp,
                registerCodeLensProvider: noopDisp,
                registerCodeActionsProvider: noopDisp,
                onDidChangeDiagnostics: noopDisp,
                getDiagnostics: () => []
            },
            workspace: {
                getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
                registerTextDocumentContentProvider: noopDisp,
                registerFileSystemProvider: noopDisp,
                onDidSaveTextDocument: noopDisp,
                onDidChangeConfiguration: noopDisp,
                onDidChangeWorkspaceFolders: noopDisp,
                onDidChangeTextDocument: noopDisp,
                onDidOpenTextDocument: noopDisp,
                textDocuments: [],
                workspaceFolders: [],
                createFileSystemWatcher: () => ({
                    onDidChange: noopDisp,
                    onDidCreate: noopDisp,
                    onDidDelete: noopDisp,
                    dispose() {}
                })
            },
            window: {
                createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
                createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
                registerFileDecorationProvider: noopDisp,
                registerCustomEditorProvider: (viewType) => {
                    registeredCustomEditors.add(viewType);
                    return noopDisp();
                },
                registerWebviewPanelSerializer: noopDisp,
                registerWebviewViewProvider: (viewId) => {
                    registeredViews.add(viewId);
                    return noopDisp();
                },
                createTreeView: (viewId) => {
                    registeredViews.add(viewId);
                    return {
                        onDidExpandElement: noopDisp,
                        onDidCollapseElement: noopDisp,
                        reveal: async () => {},
                        dispose() {}
                    };
                },
                onDidChangeActiveTextEditor: noopDisp,
                onDidChangeVisibleTextEditors: noopDisp,
                visibleTextEditors: [],
                activeTextEditor: null,
                tabGroups: { all: [] }
            },
            commands: {
                registerCommand: (cmdId) => {
                    registeredCommands.add(cmdId);
                    return noopDisp();
                },
                executeCommand: async () => {}
            }
        };

        const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-activate-smoke-"));
        const origLoad = Module._load;
        const extPath = path.join(REPO_ROOT, "src", "extension.js");
        const prevCached = require.cache[extPath];
        delete require.cache[extPath];

        const ctx = {
            extensionPath: REPO_ROOT,
            globalStorageUri: { fsPath: tmpStorage },
            subscriptions: [],
            globalState: { get: (_k, d) => d, update: async () => {} },
            workspaceState: { get: (_k, d) => d, update: async () => {} }
        };

        try {
            Module._load = function (req, parent, isMain) {
                if (req === "vscode") return fakeVscode;
                return origLoad.apply(this, arguments);
            };
            const ext = require(extPath);
            assert.equal(typeof ext.activate, "function");
            ext.activate(ctx);
            assert.ok(ctx.subscriptions.length > 50, `Expected >50 subscriptions, got ${ctx.subscriptions.length}`);

            const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
            const declaredCmds = (pkg.contributes && pkg.contributes.commands) || [];
            const missingCmds = declaredCmds
                .map((c) => c.command)
                .filter((id) => !registeredCommands.has(id));
            assert.deepEqual(missingCmds, [], `Declared package.json commands not registered during activate(): ${missingCmds.join(", ")}`);

            const declaredEditors = (pkg.contributes && pkg.contributes.customEditors) || [];
            const missingEditors = declaredEditors
                .map((e) => e.viewType)
                .filter((id) => !registeredCustomEditors.has(id));
            assert.deepEqual(missingEditors, [], `Declared customEditors not registered during activate(): ${missingEditors.join(", ")}`);

            const declaredViews = (pkg.contributes && pkg.contributes.views && pkg.contributes.views["bf1942-explorer"]) || [];
            const missingViews = declaredViews
                .map((v) => v.id)
                .filter((id) => !registeredViews.has(id));
            assert.deepEqual(missingViews, [], `Declared views not registered during activate(): ${missingViews.join(", ")}`);
        } finally {
            Module._load = origLoad;
            for (const sub of ctx.subscriptions) {
                try { if (sub && typeof sub.dispose === "function") sub.dispose(); } catch (_e) { /* ignore */ }
            }
            if (prevCached) require.cache[extPath] = prevCached;
            else delete require.cache[extPath];
            try { fs.rmSync(tmpStorage, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
        }
    });

    it("executes warm worker_threads requests, supersedes in-flight tracked checks, and disposes cleanly without Python", async () => {
        const noopDisp = () => ({ dispose() {} });
        const fakeVscode = {
            ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
            TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
            DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
            StatusBarAlignment: { Left: 1, Right: 2 },
            ProgressLocation: { Notification: 15, Window: 10 },
            QuickPickItemKind: { Separator: -1 },
            ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
            CodeActionKind: { QuickFix: "quickfix" },
            FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
            FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
            ThemeIcon: class { constructor(id) { this.id = id; } },
            ThemeColor: class { constructor(id) { this.id = id; } },
            EventEmitter: class {
                constructor() { this.event = noopDisp; }
                fire() {}
                dispose() {}
            },
            Uri: {
                file: (p) => ({ scheme: "file", fsPath: p, path: p, toString: () => `file://${p}` }),
                from: (o) => ({ scheme: o.scheme, path: o.path, query: o.query, toString: () => `${o.scheme}:${o.path}?${o.query}` }),
                parse: (s) => ({ toString: () => s })
            },
            Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
            Position: class { constructor(a, b) { this.line = a; this.character = b; } },
            Diagnostic: class { constructor(r, m, s) { this.range = r; this.message = m; this.severity = s; } },
            TreeItem: class { constructor(l, s) { this.label = l; this.collapsibleState = s; } },
            MarkdownString: class { constructor(v) { this.value = v; } },
            languages: {
                createDiagnosticCollection: () => ({ set() {}, delete() {}, clear() {}, dispose() {} }),
                registerCodeLensProvider: noopDisp,
                registerDocumentLinkProvider: noopDisp,
                onDidChangeDiagnostics: noopDisp,
                getDiagnostics: () => []
            },
            workspace: {
                getConfiguration: () => ({ get: (_k, d) => d, update: async () => {} }),
                registerTextDocumentContentProvider: noopDisp,
                registerFileSystemProvider: noopDisp,
                onDidSaveTextDocument: noopDisp,
                onDidChangeConfiguration: noopDisp,
                onDidChangeWorkspaceFolders: noopDisp,
                onDidChangeTextDocument: noopDisp,
                onDidOpenTextDocument: noopDisp,
                textDocuments: [],
                workspaceFolders: [],
                createFileSystemWatcher: () => ({
                    onDidChange: noopDisp,
                    onDidCreate: noopDisp,
                    onDidDelete: noopDisp,
                    dispose() {}
                })
            },
            window: {
                createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
                createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
                registerFileDecorationProvider: noopDisp,
                registerCustomEditorProvider: noopDisp,
                registerWebviewPanelSerializer: noopDisp,
                registerWebviewViewProvider: noopDisp,
                createTreeView: () => ({
                    onDidExpandElement: noopDisp,
                    onDidCollapseElement: noopDisp,
                    reveal: async () => {},
                    dispose() {}
                }),
                onDidChangeActiveTextEditor: noopDisp,
                onDidChangeVisibleTextEditors: noopDisp,
                visibleTextEditors: [],
                activeTextEditor: null,
                tabGroups: { all: [] }
            },
            commands: {
                registerCommand: noopDisp,
                executeCommand: async () => {}
            }
        };

        const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-worker-smoke-"));
        const ctx = {
            extensionPath: REPO_ROOT,
            globalStorageUri: { fsPath: tmpStorage },
            subscriptions: [],
            globalState: { get: (_k, d) => d, update: async () => {} },
            workspaceState: { get: (_k, d) => d, update: async () => {} }
        };

        try {
            const { createVfsController } = require(path.join(REPO_ROOT, "src", "vfs_integration.js"));
            const ctrl = createVfsController(fakeVscode, ctx);

            // 1. Warm sequential calls reuse the persistent worker
            const r1 = await ctrl.execTool(["probe-rfa", "--json"]);
            assert.equal(r1.exitCode, 0);
            assert.equal(JSON.parse(r1.stdout).ready, true);

            const r2 = await ctrl.execTool(["probe-rfa", "--json"]);
            assert.equal(r2.exitCode, 0);
            assert.equal(JSON.parse(r2.stdout).ready, true);

            // 2. Back-to-back tracked checks immediately supersede & terminate the stale job
            const pFirst = ctrl.execTool(["probe-rfa", "--json"], { trackChild: true });
            const pSecond = ctrl.execTool(["probe-rfa", "--json"], { trackChild: true });
            const [resFirst, resSecond] = await Promise.all([pFirst, pSecond]);
            assert.equal(resFirst.cancelled, true);
            assert.equal(resSecond.cancelled, false);
            assert.equal(JSON.parse(resSecond.stdout).ready, true);
        } finally {
            for (const sub of ctx.subscriptions) {
                try { if (sub && typeof sub.dispose === "function") sub.dispose(); } catch (_e) { /* ignore */ }
            }
            try { fs.rmSync(tmpStorage, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
        }
    });
});
