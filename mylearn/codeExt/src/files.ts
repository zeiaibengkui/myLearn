import * as vscode from "vscode";
import { findKnowledgeRoots, type KnowledgeRoot } from "./kb";

type TreeNodeKind = "root" | "section" | "directory" | "file";

export interface KnowledgeTreeNode {
    kind: TreeNodeKind;
    label: string;
    uri: vscode.Uri;
    root: KnowledgeRoot;
}

export class KnowledgeTreeProvider implements vscode.TreeDataProvider<KnowledgeTreeNode> {
    private readonly changed = new vscode.EventEmitter<KnowledgeTreeNode | undefined>();
    private roots: KnowledgeRoot[] | undefined;

    readonly onDidChangeTreeData = this.changed.event;

    refresh(): void {
        this.roots = undefined;
        this.changed.fire(undefined);
    }

    async getTreeItem(node: KnowledgeTreeNode): Promise<vscode.TreeItem> {
        const isContainer = node.kind !== "file";
        const item = new vscode.TreeItem(
            node.label,
            isContainer
                ? vscode.TreeItemCollapsibleState.Collapsed
                : vscode.TreeItemCollapsibleState.None
        );

        item.id = `${node.kind}:${node.uri.toString()}`;
        item.contextValue = `mylearn.${node.kind}`;
        item.tooltip = vscode.workspace.asRelativePath(node.uri, false);

        if (node.kind === "root") {
            item.iconPath = new vscode.ThemeIcon("book");
        } else if (node.kind === "section") {
            item.iconPath = new vscode.ThemeIcon(
                node.label === "Problems" ? "symbol-class" : "note"
            );
        } else if (node.kind === "directory") {
            item.iconPath = vscode.ThemeIcon.Folder;
        } else {
            item.resourceUri = node.uri;
            item.iconPath = vscode.ThemeIcon.File;
            item.command = {
                command: "mylearn.openFile",
                title: "Open",
                arguments: [node.uri],
            };
        }

        return item;
    }

    async getChildren(node?: KnowledgeTreeNode): Promise<KnowledgeTreeNode[]> {
        this.roots ??= await findKnowledgeRoots();

        if (!node) {
            if (this.roots.length > 1) {
                return this.roots.map((root) => ({
                    kind: "root",
                    label: root.name,
                    uri: root.uri,
                    root,
                }));
            }
            return this.roots[0] ? this.sections(this.roots[0]) : [];
        }

        if (node.kind === "root") return this.sections(node.root);

        let entries: [string, vscode.FileType][];
        try {
            entries = await vscode.workspace.fs.readDirectory(node.uri);
        } catch {
            return [];
        }

        return entries
            .filter(([name]) => !name.startsWith(".") && name !== "node_modules")
            .sort(([aName, aType], [bName, bType]) => {
                const aDir = Boolean(aType & vscode.FileType.Directory);
                const bDir = Boolean(bType & vscode.FileType.Directory);
                return Number(bDir) - Number(aDir) || aName.localeCompare(bName);
            })
            .map(([name, type]) => ({
                kind: type & vscode.FileType.Directory ? "directory" : "file",
                label: name,
                uri: vscode.Uri.joinPath(node.uri, name),
                root: node.root,
            }));
    }

    private sections(root: KnowledgeRoot): KnowledgeTreeNode[] {
        return [
            {
                kind: "section" as const,
                label: "Problems",
                uri: vscode.Uri.joinPath(root.uri, "problems"),
                root,
            },
            {
                kind: "section" as const,
                label: "Notes",
                uri: vscode.Uri.joinPath(root.uri, "notes"),
                root,
            },
        ];
    }
}
