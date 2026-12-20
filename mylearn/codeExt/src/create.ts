import path from "node:path";
import * as vscode from "vscode";
import type { KnowledgeTreeNode } from "./files";
import { findKnowledgeRoots, type KnowledgeRoot } from "./kb";

function parentUri(uri: vscode.Uri): vscode.Uri {
    return uri.with({ path: path.posix.dirname(uri.path) });
}

function segmentError(name: string): string | undefined {
    if (!name.trim()) return "A name is required.";
    if (name === "." || name === "..") return "That name is reserved.";
    if (/[\\/]/.test(name)) return "Use one file or folder name, not a path.";
    if (/[\x00-\x1f<>:"|?*]/.test(name)) return "The name contains an unsupported character.";
    if (name.startsWith(".")) return "Hidden names are not supported.";
    return undefined;
}

async function exists(uri: vscode.Uri): Promise<boolean> {
    try {
        await vscode.workspace.fs.stat(uri);
        return true;
    } catch {
        return false;
    }
}

async function chooseRoot(
    selected: KnowledgeTreeNode | undefined,
    fallbackUri: vscode.Uri | undefined
): Promise<vscode.Uri | undefined> {
    if (selected) {
        return selected.kind === "file" ? parentUri(selected.uri) : selected.uri;
    }

    const roots = await findKnowledgeRoots();
    if (roots.length === 0) {
        void vscode.window.showWarningMessage("No myLearn knowledge base was found.");
        return undefined;
    }

    if (fallbackUri) {
        const parent = parentUri(fallbackUri);
        if (
            roots.some(
                (root) =>
                    parent.path === root.uri.path ||
                    parent.path.startsWith(`${root.uri.path}/`)
            )
        ) {
            return parent;
        }
    }

    let root: KnowledgeRoot;
    if (roots.length === 1) {
        root = roots[0];
    } else {
        const picked = await vscode.window.showQuickPick(
            roots.map((item) => ({ label: item.name, root: item })),
            { placeHolder: "Choose a myLearn knowledge base" }
        );
        if (!picked) return undefined;
        root = picked.root;
    }

    const notes = vscode.Uri.joinPath(root.uri, "notes");
    await vscode.workspace.fs.createDirectory(notes);
    return notes;
}

function markdownTemplate(fileName: string): string {
    const title = fileName.replace(/\.md$/i, "");
    return `---\ntitle: ${JSON.stringify(title)}\n---\n\n# ${title}\n\n`;
}

export async function addFile(
    selected: KnowledgeTreeNode | undefined,
    fallbackUri: vscode.Uri | undefined,
    afterCreate: () => void
): Promise<void> {
    const folder = await chooseRoot(selected, fallbackUri);
    if (!folder) return;

    const input = await vscode.window.showInputBox({
        title: "Add File",
        prompt: "File name. Markdown is used when no extension is provided.",
        value: "untitled.md",
        validateInput: segmentError,
    });
    if (!input) return;

    const trimmed = input.trim();
    const hasKnownExtension =
        /\.(?:md|markdown|txt|cpp|cc|cxx|h|hpp|json|ya?ml)$/i.test(trimmed);
    const fileName = hasKnownExtension ? trimmed : `${trimmed}.md`;
    const uri = vscode.Uri.joinPath(folder, fileName);
    if (await exists(uri)) {
        void vscode.window.showErrorMessage(`"${fileName}" already exists.`);
        return;
    }

    const content = fileName.toLowerCase().endsWith(".md") ? markdownTemplate(fileName) : "";
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
    afterCreate();
    await vscode.commands.executeCommand("mylearn.openFile", uri);
}

export async function addFolder(
    selected: KnowledgeTreeNode | undefined,
    fallbackUri: vscode.Uri | undefined,
    afterCreate: () => void
): Promise<void> {
    const parent = await chooseRoot(selected, fallbackUri);
    if (!parent) return;

    const name = await vscode.window.showInputBox({
        title: "Add Folder",
        prompt: "Folder name",
        value: "new-folder",
        validateInput: segmentError,
    });
    if (!name) return;

    const trimmed = name.trim();
    const uri = vscode.Uri.joinPath(parent, trimmed);
    if (await exists(uri)) {
        void vscode.window.showErrorMessage(`"${trimmed}" already exists.`);
        return;
    }

    await vscode.workspace.fs.createDirectory(uri);
    afterCreate();
}
