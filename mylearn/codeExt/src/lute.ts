import { createRequire } from "node:module";
import path from "node:path";
import * as vscode from "vscode";
import type { LuteJsonRenderer } from "../shared/headingRefactor";

export interface LuteRuntime extends LuteJsonRenderer {
    FormatStr(name: string, markdown: string): string;
    SetAutoSpace?(enable: boolean): void;
    SetFixTermTypo?(enable: boolean): void;
}

let luteCache: LuteRuntime | undefined;

export function loadLute(extensionUri: vscode.Uri): LuteRuntime {
    if (luteCache) return luteCache;
    const runtimeRequire = createRequire(
        path.join(extensionUri.fsPath, "package.json")
    );
    runtimeRequire(
        path.join(
            extensionUri.fsPath,
            "dist",
            "webview",
            "vditor",
            "dist",
            "js",
            "lute",
            "lute.min.js"
        )
    );
    const globalLute = (globalThis as { Lute?: { New(): LuteRuntime } }).Lute;
    if (!globalLute) {
        throw new Error("The bundled Lute runtime could not be loaded.");
    }
    luteCache = globalLute.New();
    return luteCache;
}

function formatDocumentEdits(
    document: vscode.TextDocument,
    extensionUri: vscode.Uri
): vscode.TextEdit[] {
    if (document.languageId !== "markdown") return [];

    const configuration = vscode.workspace.getConfiguration("mylearn");
    const lute = loadLute(extensionUri);
    lute.SetAutoSpace?.(configuration.get<boolean>("format.autoSpace", true));
    lute.SetFixTermTypo?.(configuration.get<boolean>("format.fixTermTypo", true));

    const source = document.getText();
    const formatted = lute.FormatStr("", source);
    if (formatted === source) return [];
    return [
        vscode.TextEdit.replace(
            new vscode.Range(
                document.positionAt(0),
                document.positionAt(source.length)
            ),
            formatted
        ),
    ];
}

export function createLuteFormattingProvider(
    extensionUri: vscode.Uri
): vscode.DocumentFormattingEditProvider {
    return {
        provideDocumentFormattingEdits(document) {
            try {
                return formatDocumentEdits(document, extensionUri);
            } catch (error) {
                void vscode.window.showErrorMessage(
                    `Lute formatting failed: ${
                        error instanceof Error ? error.message : String(error)
                    }`
                );
                return [];
            }
        },
    };
}

export async function formatTextEditorWithLute(
    editor: vscode.TextEditor,
    extensionUri: vscode.Uri
): Promise<void> {
    if (editor.document.languageId !== "markdown") {
        void vscode.window.showWarningMessage("The active editor is not a Markdown document.");
        return;
    }

    const edits = formatDocumentEdits(editor.document, extensionUri);
    if (!edits.length) return;
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.set(editor.document.uri, edits);
    await vscode.workspace.applyEdit(workspaceEdit);
}
