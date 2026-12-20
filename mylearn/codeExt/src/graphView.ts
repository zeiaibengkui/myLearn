import * as vscode from "vscode";
import { buildGraph, type GraphSnapshot } from "./graph";
import { findKnowledgeRoots } from "./kb";
import { loadWebviewHtml } from "./webview";

async function openUri(uri: vscode.Uri): Promise<void> {
    await vscode.commands.executeCommand(
        uri.path.toLowerCase().endsWith(".md") ? "vscode.openWith" : "vscode.open",
        ...(uri.path.toLowerCase().endsWith(".md")
            ? [uri, "mylearn.markdownEditor"]
            : [uri])
    );
}

export class GraphPanel {
    private panel: vscode.WebviewPanel | undefined;
    private refreshing: Promise<void> | undefined;
    private allowedUris = new Set<string>();
    private currentFile: string | undefined;

    constructor(private readonly extensionUri: vscode.Uri) {}

    async open(): Promise<void> {
        if (this.panel) {
            this.panel.reveal(undefined, false);
            await this.refresh();
            return;
        }

        const panel = vscode.window.createWebviewPanel(
            "mylearn.graphPanel",
            "myLearn Graph",
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(this.extensionUri, "dist", "webview"),
                ],
            }
        );
        this.panel = panel;

        panel.webview.onDidReceiveMessage(
            async (message: unknown) => {
                if (!message || typeof message !== "object") return;
                const data = message as { type?: string; uri?: string; url?: string };

                if (data.type === "ready" || data.type === "refresh") {
                    await this.refresh();
                } else if (
                    data.type === "openFile" &&
                    data.uri &&
                    this.allowedUris.has(data.uri)
                ) {
                    const uri = vscode.Uri.parse(data.uri);
                    this.setCurrentFile(uri);
                    await openUri(uri);
                } else if (data.type === "openExternal" && data.url) {
                    const target = vscode.Uri.parse(data.url);
                    if (target.scheme === "https" || target.scheme === "http") {
                        await vscode.env.openExternal(target);
                    }
                }
            },
            undefined
        );

        panel.onDidDispose(() => {
            if (this.panel === panel) this.panel = undefined;
        });

        panel.webview.html = await loadWebviewHtml(
            panel.webview,
            this.extensionUri,
            "graph.html"
        );
    }

    setCurrentFile(uri: vscode.Uri | undefined): void {
        this.currentFile = uri?.toString();
        void this.post({ type: "currentFile", uri: this.currentFile });
    }

    async refresh(): Promise<void> {
        this.refreshing ??= this.doRefresh().finally(() => {
            this.refreshing = undefined;
        });
        return this.refreshing;
    }

    private async doRefresh(): Promise<void> {
        if (!this.panel) return;
        await this.post({ type: "loading" });

        try {
            const snapshot = await buildGraph(await findKnowledgeRoots());
            this.allowedUris = new Set(snapshot.files.map((file) => file.uri));
            await this.post({ type: "graph", snapshot });
            if (this.currentFile) {
                await this.post({ type: "currentFile", uri: this.currentFile });
            }
        } catch (error) {
            await this.post({
                type: "error",
                message: error instanceof Error ? error.message : String(error),
            });
        }
    }

    private async post(message: { type: string } & Record<string, unknown>): Promise<void> {
        await this.panel?.webview.postMessage(message);
    }
}

export type GraphWebviewMessage =
    | { type: "loading" }
    | { type: "graph"; snapshot: GraphSnapshot }
    | { type: "currentFile"; uri?: string }
    | { type: "error"; message: string };
