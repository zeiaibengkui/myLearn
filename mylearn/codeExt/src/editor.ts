import * as vscode from "vscode";
import { resolveEditorTheme } from "./editorTheme";
import { extractHeadingToFile, type ExtractHeadingPayload } from "./refactor";
import { loadWebviewHtml } from "./webview";

type EditorMessage =
    | { type: "ready" }
    | { type: "change"; text: string }
    | { type: "save" }
    | { type: "openExternal"; url: string }
    | { type: "formatError"; message: string }
    | { type: "extractHeading"; payload: ExtractHeadingPayload };

export class MarkdownEditorProvider implements vscode.CustomTextEditorProvider {
    static readonly viewType = "mylearn.markdownEditor";
    private activePanel: vscode.WebviewPanel | undefined;

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly onCurrentFile: (uri: vscode.Uri | undefined) => void
    ) {}

    formatActive(): void {
        if (!this.activePanel) {
            void vscode.window.showWarningMessage(
                "Open a Markdown file with the myLearn editor first."
            );
            return;
        }
        void this.activePanel.webview.postMessage({ type: "format" });
    }

    extractActive(): void {
        if (!this.activePanel) {
            void vscode.window.showWarningMessage(
                "Open a Markdown file with the myLearn editor first."
            );
            return;
        }
        void this.activePanel.webview.postMessage({ type: "extractHeading" });
    }

    async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel
    ): Promise<void> {
        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
            ],
        };

        let syncingFromWebview: string | undefined;
        const webviewBase = webviewPanel.webview
            .asWebviewUri(
                vscode.Uri.joinPath(this.extensionUri, "dist", "webview")
            )
            .toString()
            .replace(/\/$/, "");
        const cdn = `${webviewBase}/vditor`;

        const postDocument = (type: "init" | "setValue") => {
            void webviewPanel.webview.postMessage({
                type,
                text: document.getText(),
                cdn,
                mode: vscode.workspace
                    .getConfiguration("mylearn")
                    .get<"sv" | "ir" | "wysiwyg">("editor.mode", "ir"),
                theme: resolveEditorTheme(cdn, webviewBase),
                formatOptions: {
                    autoSpace: vscode.workspace
                        .getConfiguration("mylearn")
                        .get<boolean>("format.autoSpace", true),
                    fixTermTypo: vscode.workspace
                        .getConfiguration("mylearn")
                        .get<boolean>("format.fixTermTypo", true),
                },
            });
        };

        const messageSubscription = webviewPanel.webview.onDidReceiveMessage(
            async (message: unknown) => {
                if (!message || typeof message !== "object") return;
                const data = message as EditorMessage;

                if (data.type === "ready") {
                    postDocument("init");
                    return;
                }

                if (data.type === "save") {
                    await document.save();
                    return;
                }

                if (data.type === "formatError") {
                    void vscode.window.showErrorMessage(
                        `Lute formatting failed: ${data.message}`
                    );
                    return;
                }

                if (data.type === "extractHeading") {
                    await extractHeadingToFile(document, data.payload);
                    return;
                }

                if (data.type === "openExternal") {
                    const uri = vscode.Uri.parse(data.url);
                    if (uri.scheme === "https" || uri.scheme === "http") {
                        await vscode.env.openExternal(uri);
                    }
                    return;
                }

                if (data.type !== "change" || typeof data.text !== "string") return;
                if (data.text === document.getText()) return;

                syncingFromWebview = data.text;
                const edit = new vscode.WorkspaceEdit();
                edit.replace(
                    document.uri,
                    new vscode.Range(
                        document.positionAt(0),
                        document.positionAt(document.getText().length)
                    ),
                    data.text
                );
                const applied = await vscode.workspace.applyEdit(edit);
                if (!applied) syncingFromWebview = undefined;
            },
            undefined
        );

        const documentSubscription = vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.uri.toString() !== document.uri.toString()) return;
            const text = event.document.getText();
            if (syncingFromWebview !== undefined) {
                if (text === syncingFromWebview) {
                    syncingFromWebview = undefined;
                    return;
                }
                syncingFromWebview = undefined;
            }
            void webviewPanel.webview.postMessage({ type: "setValue", text });
        });

        const saveSubscription = vscode.workspace.onDidSaveTextDocument((saved) => {
            if (saved.uri.toString() === document.uri.toString()) {
                void webviewPanel.webview.postMessage({ type: "saved" });
            }
        });

        const postTheme = () => {
            void webviewPanel.webview.postMessage({
                type: "theme",
                theme: resolveEditorTheme(cdn, webviewBase),
            });
        };
        const themeSubscription = vscode.window.onDidChangeActiveColorTheme(postTheme);
        const configurationSubscription = vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration("mylearn.editor.theme")) postTheme();
            if (
                event.affectsConfiguration("mylearn.format.autoSpace") ||
                event.affectsConfiguration("mylearn.format.fixTermTypo")
            ) {
                void webviewPanel.webview.postMessage({
                    type: "formatOptions",
                    options: {
                        autoSpace: vscode.workspace
                            .getConfiguration("mylearn")
                            .get<boolean>("format.autoSpace", true),
                        fixTermTypo: vscode.workspace
                            .getConfiguration("mylearn")
                            .get<boolean>("format.fixTermTypo", true),
                    },
                });
            }
        });
        const viewStateSubscription = webviewPanel.onDidChangeViewState((event) => {
            if (event.webviewPanel.active) {
                this.activePanel = event.webviewPanel;
                this.onCurrentFile(document.uri);
            }
        });

        this.onCurrentFile(document.uri);
        if (webviewPanel.active) this.activePanel = webviewPanel;

        webviewPanel.onDidDispose(() => {
            if (this.activePanel === webviewPanel) this.activePanel = undefined;
            messageSubscription.dispose();
            documentSubscription.dispose();
            saveSubscription.dispose();
            themeSubscription.dispose();
            configurationSubscription.dispose();
            viewStateSubscription.dispose();
        });

        webviewPanel.webview.html = await loadWebviewHtml(
            webviewPanel.webview,
            this.extensionUri,
            "editor.html"
        );
    }
}
