import path from "node:path";
import * as vscode from "vscode";
import { readText, uriKey, type KnowledgeRoot } from "./kb";

interface MindmapInline {
    type: string;
    value?: string;
    url?: string;
    children?: MindmapInline[];
    [key: string]: unknown;
}

export interface MindmapNode {
    id: string;
    type: string;
    content: MindmapInline[];
    notes: unknown[];
    data: Record<string, unknown>;
    children: MindmapNode[];
}

type MarkmapParser = {
    parse(markdown: string, options?: { plugins?: unknown[] }): { root: MindmapNode };
};

export interface GraphFile {
    nodeId: string;
    uri: string;
    title: string;
}

export interface GraphSnapshot {
    mindmap: MindmapNode;
    files: GraphFile[];
    generatedAt: number;
}

interface NoteEntry {
    uri: vscode.Uri;
    root: KnowledgeRoot;
    kind: "problem" | "note";
    group: string;
    title: string;
}

function pathName(uri: vscode.Uri): string {
    const parts = decodeURIComponent(uri.path).split("/").filter(Boolean);
    return parts.at(-1) || "untitled";
}

function titleFromText(text: string, fallback: string): string {
    const match = /^title:\s*(.+)$/m.exec(text.slice(0, 4096));
    return match ? match[1].trim().replace(/^["']|["']$/g, "") : fallback;
}

function bodyFromText(text: string): string {
    const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
    return match ? text.slice(match[0].length) : text;
}

async function markdownFiles(uri: vscode.Uri): Promise<vscode.Uri[]> {
    let entries: [string, vscode.FileType][];
    try {
        entries = await vscode.workspace.fs.readDirectory(uri);
    } catch {
        return [];
    }
    return entries
        .filter(
            ([name, type]) =>
                Boolean(type & vscode.FileType.File) && name.toLowerCase().endsWith(".md")
        )
        .map(([name]) => vscode.Uri.joinPath(uri, name))
        .sort((a, b) => a.path.localeCompare(b.path));
}

async function walkMarkdown(uri: vscode.Uri, output: vscode.Uri[]): Promise<void> {
    let entries: [string, vscode.FileType][];
    try {
        entries = await vscode.workspace.fs.readDirectory(uri);
    } catch {
        return;
    }

    for (const [name, type] of entries) {
        if (name.startsWith(".") || name === "node_modules") continue;
        const child = vscode.Uri.joinPath(uri, name);
        if (type & vscode.FileType.Directory) {
            await walkMarkdown(child, output);
        } else if (name.toLowerCase().endsWith(".md")) {
            output.push(child);
        }
    }
}

async function collectNotes(root: KnowledgeRoot): Promise<NoteEntry[]> {
    const notes: NoteEntry[] = [];
    const problemsUri = vscode.Uri.joinPath(root.uri, "problems");

    let categories: [string, vscode.FileType][] = [];
    try {
        categories = await vscode.workspace.fs.readDirectory(problemsUri);
    } catch {
        // A knowledge base may have notes only.
    }

    for (const [category, categoryType] of categories.sort(([a], [b]) =>
        a.localeCompare(b)
    )) {
        if (!(categoryType & vscode.FileType.Directory) || category.startsWith(".")) continue;
        const categoryUri = vscode.Uri.joinPath(problemsUri, category);
        let problemDirs: [string, vscode.FileType][] = [];
        try {
            problemDirs = await vscode.workspace.fs.readDirectory(categoryUri);
        } catch {
            continue;
        }

        for (const [name, type] of problemDirs.sort(([a], [b]) => a.localeCompare(b))) {
            if (!(type & vscode.FileType.Directory) || name.startsWith(".")) continue;
            const dir = vscode.Uri.joinPath(categoryUri, name);
            const files = await markdownFiles(dir);
            const chosen =
                files.find((uri) => pathName(uri).toLowerCase() === "problem.md") ?? files[0];
            if (!chosen) continue;
            const text = await readText(chosen);
            notes.push({
                uri: chosen,
                root,
                kind: "problem",
                group: category,
                title: titleFromText(text, name),
            });
        }
    }

    const notesUri = vscode.Uri.joinPath(root.uri, "notes");
    const files: vscode.Uri[] = [];
    await walkMarkdown(notesUri, files);
    for (const uri of files.sort((a, b) => a.path.localeCompare(b.path))) {
        const name = pathName(uri).replace(/\.md$/i, "");
        const parent = pathName(uri.with({ path: path.posix.dirname(uri.path) }));
        const text = await readText(uri);
        const relParts = vscode.workspace.asRelativePath(uri, false).split("/");
        const notesAt = relParts.indexOf("notes");
        const group = notesAt >= 0 && relParts[notesAt + 1] ? relParts[notesAt + 1] : "notes";
        notes.push({
            uri,
            root,
            kind: "note",
            group,
            title: titleFromText(text, name.toLowerCase() === "index" ? parent : name),
        });
    }

    return notes;
}

function nodeId(prefix: string, value: string): string {
    let hash = 2166136261;
    for (const char of value) {
        hash ^= char.codePointAt(0) ?? 0;
        hash = Math.imul(hash, 16777619);
    }
    return `${prefix}-${(hash >>> 0).toString(36)}`;
}

function textContent(value: string): MindmapInline[] {
    return [{ type: "text", value }];
}

function linkContent(url: string, children: MindmapInline[]): MindmapInline[] {
    return [{ type: "link", url, children }];
}

function headingDepth(node: MindmapNode): number {
    return typeof node.data.depth === "number" ? node.data.depth : 0;
}

function inlineText(items: MindmapInline[]): string {
    return items
        .map((item) => {
            if ("value" in item && typeof item.value === "string") return item.value;
            if (item.children) return inlineText(item.children);
            return "";
        })
        .join("");
}

function plainText(node: MindmapNode): string {
    return inlineText(node.content).trim();
}

function scopeNodeIds(node: MindmapNode, scope: string): MindmapNode {
    return {
        ...node,
        id: `${scope}-${node.id}`,
        children: node.children.map((child) => scopeNodeIds(child, scope)),
    };
}

function fileBranch(
    entry: NoteEntry,
    id: string,
    body: string,
    parse: (markdown: string) => MindmapNode
): MindmapNode {
    const parsed = parse(body);
    let label = entry.title;
    let children = parsed.children;
    let notes = parsed.notes;

    if (parsed.type === "heading" && headingDepth(parsed) === 1) {
        label = plainText(parsed) || entry.title;
        children = parsed.children;
        notes = parsed.notes;
    } else if (parsed.type === "root") {
        const h1 = parsed.children.find(
            (node) => node.type === "heading" && headingDepth(node) === 1
        );
        if (h1) {
            label = plainText(h1) || entry.title;
            children = h1.children;
            notes = h1.notes;
        }
    } else {
        children = [parsed];
        notes = [];
    }

    const uri = entry.uri.toString();
    return {
        id,
        type: "heading",
        content: linkContent(`#${id}`, textContent(label)),
        notes,
        data: {
            depth: 2,
            mylearnFile: true,
            mylearnUri: uri,
            mylearnKind: entry.kind,
            mylearnGroup: entry.group,
            mylearnTitle: entry.title,
        },
        children: children.map((child) => scopeNodeIds(child, id)),
    };
}

function assertUniqueIds(root: MindmapNode): void {
    const seen = new Set<string>();
    const visit = (node: MindmapNode): void => {
        if (seen.has(node.id)) {
            throw new Error(`Duplicate Markmap node id: ${node.id}`);
        }
        seen.add(node.id);
        for (const child of node.children) visit(child);
    };
    visit(root);
}

export async function buildGraph(roots: KnowledgeRoot[]): Promise<GraphSnapshot> {
    const [{ parse }, { remarkMath }] = (await Promise.all([
        import("@markmap/parse"),
        import("@markmap/plugin-math"),
    ])) as unknown as [MarkmapParser, { remarkMath: unknown }];
    const parseMarkdown = (markdown: string) =>
        parse(markdown, { plugins: [remarkMath] }).root;
    const mindmap: MindmapNode = {
        id: "root",
        type: "root",
        content: textContent("myLearn"),
        notes: [],
        data: {},
        children: [],
    };
    const groups = new Map<string, MindmapNode>();
    const files: GraphFile[] = [];

    for (const root of roots) {
        for (const entry of await collectNotes(root)) {
            const groupKey = `${uriKey(root.uri)}:${entry.kind}:${entry.group}`;
            let group = groups.get(groupKey);
            if (!group) {
                group = {
                    id: nodeId("group", groupKey),
                    type: "heading",
                    content: textContent(entry.group),
                    notes: [],
                    data: {
                        depth: 1,
                        mylearnGroup: groupKey,
                    },
                    children: [],
                };
                groups.set(groupKey, group);
                mindmap.children.push(group);
            }

            const fileId = `file-${files.length.toString(36)}-${nodeId("file", uriKey(entry.uri)).slice(5)}`;
            const text = await readText(entry.uri);
            group.children.push(fileBranch(entry, fileId, bodyFromText(text), parseMarkdown));
            files.push({
                nodeId: fileId,
                uri: entry.uri.toString(),
                title: entry.title,
            });
        }
    }

    assertUniqueIds(mindmap);
    return { mindmap, files, generatedAt: Date.now() };
}
