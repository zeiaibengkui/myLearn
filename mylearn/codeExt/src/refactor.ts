import path from "node:path";
import * as vscode from "vscode";
import {
    extractHeadingSection,
    headingIndexAtOffset,
    type ExtractHeadingPayload,
    type LuteJsonRenderer,
} from "../shared/headingRefactor";
import { fileExists, findKnowledgeRoots } from "./kb";
import { loadLute } from "./lute";

export type { ExtractHeadingPayload } from "../shared/headingRefactor";

interface TargetPick extends vscode.QuickPickItem {
    uri?: vscode.Uri;
    createNew?: boolean;
}

function fullRange(document: vscode.TextDocument): vscode.Range {
    return new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length)
    );
}

function sectionBlock(section: string, eol = "\n"): string {
    return section
        .replace(/\r\n/g, "\n")
        .replace(/^\n+|\n+$/g, "")
        .replace(/\n/g, eol);
}

function appendSection(existing: string, section: string): string {
    const eol = existing.includes("\r\n") ? "\r\n" : "\n";
    const block = sectionBlock(section, eol);
    const current = existing.replace(/(?:\r?\n)+$/, "");
    return current.trim() ? `${current}${eol}${eol}${block}${eol}` : `${block}${eol}`;
}

function slugFromTitle(title: string): string {
    return (
        title
            .normalize("NFKC")
            .replace(/[^\p{L}\p{N}]+/gu, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 64) || "section"
    );
}

function markdownName(value: string): string {
    const trimmed = value.trim();
    return /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
}

function escapeLinkLabel(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function encodeLinkSegment(segment: string): string {
    if (segment === "." || segment === "..") return segment;
    return encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (character) =>
            `%${character.charCodeAt(0).toString(16).toUpperCase()}`
    );
}

function relativeMarkdownPath(source: vscode.Uri, target: vscode.Uri): string {
    const relative = path.posix.relative(
        path.posix.dirname(source.path),
        target.path
    );
    const normalized =
        relative && !relative.startsWith("../") && !relative.startsWith("./")
            ? `./${relative}`
            : relative;
    return normalized.split("/").map(encodeLinkSegment).join("/");
}

function withExtractedLink(
    source: vscode.Uri,
    target: vscode.Uri,
    payload: ExtractHeadingPayload
): string {
    const relative = relativeMarkdownPath(source, target);
    const link = `[${escapeLinkLabel(payload.title)}](${relative})`;
    const offset = Math.max(
        0,
        Math.min(payload.remainingText.length, payload.linkOffset)
    );
    return `${payload.remainingText.slice(0, offset)}${link}${payload.remainingText.slice(offset)}`;
}

function isInside(uri: vscode.Uri, root: vscode.Uri): boolean {
    return uri.path === root.path || uri.path.startsWith(`${root.path}/`);
}

async function collectMarkdownFiles(root: vscode.Uri, output: Set<string>): Promise<void> {
    let entries: [string, vscode.FileType][];
    try {
        entries = await vscode.workspace.fs.readDirectory(root);
    } catch {
        return;
    }

    for (const [name, type] of entries) {
        if (name.startsWith(".") || name === "node_modules") continue;
        const uri = vscode.Uri.joinPath(root, name);
        if (type & vscode.FileType.Directory) {
            await collectMarkdownFiles(uri, output);
        } else if (type & vscode.FileType.File && name.toLowerCase().endsWith(".md")) {
            output.add(uri.toString());
        }
    }
}

async function markdownTargets(source: vscode.Uri): Promise<vscode.Uri[]> {
    const roots = await findKnowledgeRoots();
    const rootUris = roots.map((root) => root.uri);
    if (!rootUris.some((root) => isInside(source, root))) {
        const workspace = (vscode.workspace.workspaceFolders ?? [])
            .map((folder) => folder.uri)
            .find((root) => isInside(source, root));
        rootUris.push(workspace ?? source.with({ path: path.posix.dirname(source.path) }));
    }

    const uniqueRoots = new Map<string, vscode.Uri>();
    for (const root of rootUris) uniqueRoots.set(root.toString(), root);
    const files = new Set<string>();
    for (const root of uniqueRoots.values()) await collectMarkdownFiles(root, files);
    files.delete(source.toString());

    return [...files.values()]
        .map((value) => vscode.Uri.parse(value))
        .sort((a, b) =>
            vscode.workspace
                .asRelativePath(a, false)
                .localeCompare(vscode.workspace.asRelativePath(b, false))
        );
}

async function chooseNewFile(
    source: vscode.Uri,
    payload: ExtractHeadingPayload
): Promise<vscode.Uri | undefined> {
    const folder = source.with({ path: path.posix.dirname(source.path) });
    const suggested = markdownName(slugFromTitle(payload.title));
    const input = await vscode.window.showInputBox({
        title: "Extract Heading",
        prompt: "New Markdown file name (created next to the current file)",
        value: suggested,
        validateInput: async (value) => {
            const name = markdownName(value);
            if (!name || name === ".md") return "A file name is required.";
            if (/[\\/]/.test(name)) return "Use a file name, not a path.";
            if (/[\x00-\x1f<>:"|?*]/.test(name)) {
                return "The name contains an unsupported character.";
            }
            if (await fileExists(vscode.Uri.joinPath(folder, name))) {
                return `"${name}" already exists.`;
            }
            return undefined;
        },
    });
    if (!input) return undefined;
    return vscode.Uri.joinPath(folder, markdownName(input));
}

async function placeExtractedHeading(
    document: vscode.TextDocument,
    payload: ExtractHeadingPayload
): Promise<void> {
    const existing = await markdownTargets(document.uri);
    const picks: TargetPick[] = [
        {
            label: "$(new-file) New Markdown file…",
            description: "Create next to the current file",
            createNew: true,
        },
    ];
    if (existing.length) {
        picks.push({
            label: "Existing files",
            kind: vscode.QuickPickItemKind.Separator,
        });
        picks.push(
            ...existing.map((uri) => ({
                label: vscode.workspace.asRelativePath(uri, false),
                uri,
            }))
        );
    }

    const picked = await vscode.window.showQuickPick(picks, {
        title: "Extract Heading",
        placeHolder: `Place "${payload.title}" as a level-1 heading in…`,
        matchOnDescription: true,
    });
    if (!picked) return;

    const createNew = picked.createNew === true;
    const target = createNew
        ? await chooseNewFile(document.uri, payload)
        : picked.uri;
    if (!target) return;

    try {
        const edit = new vscode.WorkspaceEdit();
        const metadata: vscode.WorkspaceEditEntryMetadata = {
            label: "Extract heading to file",
            needsConfirmation: false,
        };
        const remainingText = withExtractedLink(document.uri, target, payload);
        edit.replace(
            document.uri,
            fullRange(document),
            remainingText,
            metadata
        );

        let targetDocument: vscode.TextDocument | undefined;
        if (createNew) {
            edit.createFile(target, {
                ignoreIfExists: false,
                contents: new TextEncoder().encode(
                    `${sectionBlock(payload.sectionText)}\n`
                ),
            });
        } else {
            targetDocument = await vscode.workspace.openTextDocument(target);
            edit.replace(
                target,
                fullRange(targetDocument),
                appendSection(targetDocument.getText(), payload.sectionText),
                metadata
            );
        }

        if (!(await vscode.workspace.applyEdit(edit))) {
            throw new Error("VS Code rejected the workspace edit.");
        }
        if (targetDocument?.isDirty) await targetDocument.save();

        const relative = vscode.workspace.asRelativePath(target, false);
        const action = await vscode.window.showInformationMessage(
            `Extracted "${payload.title}" to ${relative} as a level-1 heading.`,
            "Open"
        );
        if (action === "Open") {
            await vscode.commands.executeCommand("mylearn.openFile", target);
        }
    } catch (error) {
        void vscode.window.showErrorMessage(
            `Extract heading failed: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    }
}

export async function extractHeadingToFile(
    document: vscode.TextDocument,
    payload: ExtractHeadingPayload
): Promise<void> {
    if (
        !payload ||
        typeof payload.title !== "string" ||
        typeof payload.remainingText !== "string" ||
        typeof payload.linkOffset !== "number" ||
        typeof payload.sectionText !== "string"
    ) {
        void vscode.window.showErrorMessage("The extracted heading payload was invalid.");
        return;
    }
    await placeExtractedHeading(document, payload);
}

export async function extractHeadingFromTextEditor(
    editor: vscode.TextEditor,
    extensionUri: vscode.Uri
): Promise<void> {
    const document = editor.document;
    if (document.languageId !== "markdown") {
        void vscode.window.showWarningMessage("The active editor is not a Markdown document.");
        return;
    }

    let lute: LuteJsonRenderer;
    try {
        lute = loadLute(extensionUri);
    } catch (error) {
        void vscode.window.showErrorMessage(
            `Lute could not be loaded: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return;
    }

    const markdown = document.getText();
    const offset = document.offsetAt(editor.selection.start);
    const heading = headingIndexAtOffset(markdown, offset, lute);
    if (!heading.ok) {
        void vscode.window.showWarningMessage(heading.message);
        return;
    }

    const result = extractHeadingSection(markdown, heading.index, lute);
    if (!result.ok) {
        void vscode.window.showWarningMessage(result.message);
        return;
    }
    await placeExtractedHeading(document, result.payload);
}
