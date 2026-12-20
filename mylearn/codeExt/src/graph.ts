import * as vscode from "vscode";
import path from "node:path";
import { fileExists, readText, uriKey, type KnowledgeRoot } from "./kb";

export interface GraphNode {
    id: string;
    label: string;
    kind: "problem" | "note" | "category" | "external";
    group: string;
    degree: number;
    uri?: string;
    externalUrl?: string;
}

export interface GraphEdge {
    source: string;
    target: string;
    kind: "group" | "ref";
}

export interface GraphSnapshot {
    nodes: GraphNode[];
    edges: GraphEdge[];
    generatedAt: number;
}

interface NoteEntry {
    uri: vscode.Uri;
    root: KnowledgeRoot;
    kind: "problem" | "note";
    group: string;
    title: string;
    fallback: string;
}

const luoguProblemRe = /luogu\.com\.cn\/problem\/([A-Za-z0-9_]+)/g;
const relativeLinkRe = /\]\((?!https?:|mailto:|#)([^)\s]+)\)/g;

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
        .filter(([name, type]) => Boolean(type & vscode.FileType.File) && name.toLowerCase().endsWith(".md"))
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
        // A KB may have notes only.
    }

    for (const [category, categoryType] of categories.sort(([a], [b]) => a.localeCompare(b))) {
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
                fallback: name,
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
            fallback: name,
        });
    }

    return notes;
}

function ownPid(entry: NoteEntry): string {
    return entry.title.split(/\s+/)[0];
}

function references(body: string): { pids: string[]; links: string[] } {
    const clean = body.replace(/```[\s\S]*?```/g, "");
    return {
        pids: [...new Set([...clean.matchAll(luoguProblemRe)].map((match) => match[1]))],
        links: [...new Set([...clean.matchAll(relativeLinkRe)].map((match) => match[1]))],
    };
}

function resolveLink(source: vscode.Uri, link: string): string {
    try {
        const decoded = decodeURIComponent(link.replace(/[?#].*$/, ""));
        return uriKey(source.with({ path: path.posix.resolve(path.posix.dirname(source.path), decoded) }));
    } catch {
        return "";
    }
}

async function noteText(entry: NoteEntry): Promise<string> {
    const files = entry.kind === "problem"
        ? await markdownFiles(vscode.Uri.joinPath(entry.uri, ".."))
        : [entry.uri];
    const bodies = await Promise.all(files.map(async (uri) => bodyFromText(await readText(uri))));
    return bodies.join("\n\n");
}

export async function buildGraph(roots: KnowledgeRoot[]): Promise<GraphSnapshot> {
    const nodes = new Map<string, GraphNode>();
    const edgeKeys = new Set<string>();
    const edges: GraphEdge[] = [];

    const addNode = (node: GraphNode) => {
        if (!nodes.has(node.id)) nodes.set(node.id, node);
    };
    const addEdge = (source: string, target: string, kind: GraphEdge["kind"]) => {
        if (source === target) return;
        const key = `${kind}:${source}:${target}`;
        if (edgeKeys.has(key)) return;
        edgeKeys.add(key);
        edges.push({ source, target, kind });
    };

    for (const root of roots) {
        const entries = await collectNotes(root);
        const rootId = uriKey(root.uri);
        const nodeId = (entry: NoteEntry) => `note:${uriKey(entry.uri)}`;

        for (const entry of entries) {
            addNode({
                id: nodeId(entry),
                label: entry.title,
                kind: entry.kind,
                group: entry.group,
                degree: 0,
                uri: entry.uri.toString(),
            });
            const groupId = `group:${rootId}:${entry.group}`;
            addNode({
                id: groupId,
                label: entry.group,
                kind: "category",
                group: entry.group,
                degree: 0,
            });
            addEdge(groupId, nodeId(entry), "group");
        }

        const byPid = new Map<string, NoteEntry>();
        const byFile = new Map<string, NoteEntry>();
        for (const entry of entries) {
            byPid.set(ownPid(entry).toLowerCase(), entry);
            byFile.set(uriKey(entry.uri), entry);
            const basename = pathName(entry.uri).replace(/\.md$/i, "").toLowerCase();
            if (basename === "problem" || basename === "index") {
                byFile.set(
                    uriKey(entry.uri.with({ path: path.posix.dirname(entry.uri.path) })),
                    entry
                );
            }
        }

        for (const entry of entries) {
            const refs = references(await noteText(entry));
            for (const pid of refs.pids) {
                if (pid.toLowerCase() === ownPid(entry).toLowerCase()) continue;
                const target = byPid.get(pid.toLowerCase());
                if (target) {
                    addEdge(nodeId(entry), nodeId(target), "ref");
                } else {
                    const id = `external:${pid.toLowerCase()}`;
                    addNode({
                        id,
                        label: pid,
                        kind: "external",
                        group: "external",
                        degree: 0,
                        externalUrl: `https://www.luogu.com.cn/problem/${pid}`,
                    });
                    addEdge(nodeId(entry), id, "ref");
                }
            }

            for (const link of refs.links) {
                const target = byFile.get(resolveLink(entry.uri, link));
                if (target) addEdge(nodeId(entry), nodeId(target), "ref");
            }
        }
    }

    for (const edge of edges) {
        const source = nodes.get(edge.source);
        const target = nodes.get(edge.target);
        if (source) source.degree++;
        if (target) target.degree++;
    }

    return {
        nodes: [...nodes.values()],
        edges,
        generatedAt: Date.now(),
    };
}

export async function hasKnowledgeFiles(root: KnowledgeRoot): Promise<boolean> {
    return (
        (await fileExists(vscode.Uri.joinPath(root.uri, "problems"))) ||
        (await fileExists(vscode.Uri.joinPath(root.uri, "notes")))
    );
}
