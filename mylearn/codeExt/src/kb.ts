import * as vscode from "vscode";

export interface KnowledgeRoot {
    uri: vscode.Uri;
    name: string;
}

export async function fileExists(uri: vscode.Uri): Promise<boolean> {
    try {
        await vscode.workspace.fs.stat(uri);
        return true;
    } catch {
        return false;
    }
}

export async function readText(uri: vscode.Uri): Promise<string> {
    const bytes = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder().decode(bytes);
}

async function hasProjectConfig(uri: vscode.Uri): Promise<boolean> {
    return fileExists(vscode.Uri.joinPath(uri, ".mylearn", "config.json"));
}

/**
 * Find configured myLearn roots in the workspace. A project is normally the
 * workspace folder itself; checking direct child folders also makes opening
 * the CLI repository work when the actual KB lives under `data/`.
 */
export async function findKnowledgeRoots(): Promise<KnowledgeRoot[]> {
    const roots = new Map<string, KnowledgeRoot>();

    const add = (uri: vscode.Uri) => {
        roots.set(uri.toString(), {
            uri,
            name: vscode.workspace.asRelativePath(uri, false) || uri.path.split("/").pop() || "myLearn",
        });
    };

    for (const folder of vscode.workspace.workspaceFolders ?? []) {
        if (await hasProjectConfig(folder.uri)) {
            add(folder.uri);
            continue;
        }

        let children: [string, vscode.FileType][];
        try {
            children = await vscode.workspace.fs.readDirectory(folder.uri);
        } catch {
            continue;
        }

        for (const [name, type] of children) {
            if (!(type & vscode.FileType.Directory) || name.startsWith(".") || name === "node_modules") {
                continue;
            }
            const child = vscode.Uri.joinPath(folder.uri, name);
            if (await hasProjectConfig(child)) add(child);
        }
    }

    return [...roots.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function uriKey(uri: vscode.Uri): string {
    const decodedPath = decodeURIComponent(uri.path);
    return `${uri.scheme}:${uri.authority}:${process.platform === "win32" ? decodedPath.toLowerCase() : decodedPath}`;
}
