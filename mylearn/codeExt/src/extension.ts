import * as vscode from "vscode";
import { addFile, addFolder } from "./create";
import { MarkdownEditorProvider } from "./editor";
import { KnowledgeTreeProvider } from "./files";
import { GraphPanel } from "./graphView";
import { createLuteFormattingProvider, formatTextEditorWithLute } from "./lute";
import { extractHeadingFromTextEditor } from "./refactor";

export function activate(context: vscode.ExtensionContext): void {
    const graphPanel = new GraphPanel(context.extensionUri);
    let currentUri: vscode.Uri | undefined;
    const setCurrentFile = (uri: vscode.Uri | undefined) => {
        currentUri = uri;
        graphPanel.setCurrentFile(uri);
    };
    const openFile = async (uri: vscode.Uri) => {
        setCurrentFile(uri);
        await vscode.commands.executeCommand(
            uri.path.toLowerCase().endsWith(".md") ? "vscode.openWith" : "vscode.open",
            ...(uri.path.toLowerCase().endsWith(".md")
                ? [uri, MarkdownEditorProvider.viewType]
                : [uri])
        );
    };
    const treeProvider = new KnowledgeTreeProvider();

    const treeView = vscode.window.createTreeView("mylearn.files", {
        treeDataProvider: treeProvider,
        showCollapseAll: true,
    });
    const refreshAfterCreate = () => {
        treeProvider.refresh();
        void graphPanel.refresh();
    };

    const markdownEditorProvider = new MarkdownEditorProvider(
        context.extensionUri,
        (uri) => {
            setCurrentFile(uri);
        }
    );

    context.subscriptions.push(
        treeView,
        vscode.window.registerCustomEditorProvider(
            MarkdownEditorProvider.viewType,
            markdownEditorProvider,
            {
                webviewOptions: { retainContextWhenHidden: true },
                supportsMultipleEditorsPerDocument: true,
            }
        ),
        vscode.languages.registerDocumentFormattingEditProvider(
            { language: "markdown" },
            createLuteFormattingProvider(context.extensionUri)
        ),
        vscode.commands.registerCommand("mylearn.openMarkdownEditor", async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || !editor.document.uri.path.toLowerCase().endsWith(".md")) {
                void vscode.window.showWarningMessage("Open a Markdown file first.");
                return;
            }
            await vscode.commands.executeCommand(
                "vscode.openWith",
                editor.document.uri,
                MarkdownEditorProvider.viewType
            );
        }),
        vscode.commands.registerCommand("mylearn.refresh", async () => {
            treeProvider.refresh();
            await graphPanel.refresh();
        }),
        vscode.commands.registerCommand("mylearn.openFile", openFile),
        vscode.commands.registerCommand("mylearn.formatMarkdown", async () => {
            const editor = vscode.window.activeTextEditor;
            if (editor?.document.languageId === "markdown") {
                await formatTextEditorWithLute(editor, context.extensionUri);
                return;
            }
            markdownEditorProvider.formatActive();
        }),
        vscode.commands.registerCommand("mylearn.extractHeading", async () => {
            const editor = vscode.window.activeTextEditor;
            if (editor?.document.languageId === "markdown") {
                await extractHeadingFromTextEditor(editor, context.extensionUri);
                return;
            }
            markdownEditorProvider.extractActive();
        }),
        vscode.commands.registerCommand("mylearn.addFile", () =>
            addFile(treeView.selection[0], currentUri, refreshAfterCreate)
        ),
        vscode.commands.registerCommand("mylearn.addFolder", () =>
            addFolder(treeView.selection[0], currentUri, refreshAfterCreate)
        ),
        vscode.commands.registerCommand("mylearn.openGraph", () => graphPanel.open()),
        vscode.window.onDidChangeActiveTextEditor((editor) => {
            if (editor) setCurrentFile(editor.document.uri);
        })
    );

    let refreshTimer: NodeJS.Timeout | undefined;
    const scheduleRefresh = () => {
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
            treeProvider.refresh();
            void graphPanel.refresh();
        }, 180);
    };

    const watchers = [
        vscode.workspace.createFileSystemWatcher("**/problems/**/*"),
        vscode.workspace.createFileSystemWatcher("**/notes/**/*"),
        vscode.workspace.createFileSystemWatcher("**/.mylearn/config.json"),
    ];
    for (const watcher of watchers) {
        context.subscriptions.push(
            watcher,
            watcher.onDidCreate(scheduleRefresh),
            watcher.onDidChange(scheduleRefresh),
            watcher.onDidDelete(scheduleRefresh)
        );
    }

    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(scheduleRefresh),
        new vscode.Disposable(() => {
            if (refreshTimer) clearTimeout(refreshTimer);
        })
    );

    if (vscode.window.activeTextEditor) {
        setCurrentFile(vscode.window.activeTextEditor.document.uri);
    }
}

export function deactivate(): void {}
