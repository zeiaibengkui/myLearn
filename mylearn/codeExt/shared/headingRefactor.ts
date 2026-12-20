interface LuteJsonNode {
    Type: string;
    HeadingLevel?: number;
    Children?: LuteJsonNode[];
}

export interface LuteJsonRenderer {
    RenderJSON(markdown: string): string;
}

export interface ExtractHeadingPayload {
    title: string;
    originalLevel: number;
    sourceText: string;
    remainingText: string;
    linkOffset: number;
    sectionText: string;
}

export type ExtractHeadingResult =
    | { ok: true; payload: ExtractHeadingPayload }
    | { ok: false; message: string };

export type HeadingIndexResult =
    | { ok: true; index: number }
    | { ok: false; message: string };

interface ScannedHeading {
    level: number;
    title: string;
    startLine: number;
    endLine: number;
    setext: boolean;
}

interface HeadingStructure {
    eol: string;
    lines: string[];
    headings: ScannedHeading[];
}

const ATX_HEADING = /^( {0,3})(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const SETEXT_UNDERLINE = /^( {0,3})(=+|-+)[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const THEMATIC_BREAK = /^ {0,3}(?:[-*_][ \t]*){3,}$/;

function stripClosingHashes(value: string): string {
    return value.replace(/[ \t]+#+[ \t]*$/, "").trim();
}

function scanHeadings(markdown: string): HeadingStructure {
    const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
    const lines = markdown.split(/\r?\n/);
    const headings: ScannedHeading[] = [];
    let index = 0;

    if ((lines[0] ?? "").replace(/^\uFEFF/, "") === "---") {
        for (let closing = 1; closing < lines.length; closing++) {
            if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[closing])) {
                index = closing + 1;
                break;
            }
        }
    }

    let fence: { char: string; length: number } | undefined;
    while (index < lines.length) {
        const line = lines[index];

        if (fence) {
            const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
            if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
                fence = undefined;
            }
            index++;
            continue;
        }

        const open = FENCE_OPEN.exec(line);
        if (open) {
            fence = { char: open[1][0], length: open[1].length };
            index++;
            continue;
        }

        const atx = ATX_HEADING.exec(line);
        if (atx) {
            headings.push({
                level: atx[2].length,
                title: stripClosingHashes(atx[3] ?? "") || "Untitled",
                startLine: index,
                endLine: index + 1,
                setext: false,
            });
            index++;
            continue;
        }

        const underline = index + 1 < lines.length ? SETEXT_UNDERLINE.exec(lines[index + 1]) : null;
        if (
            underline &&
            line.trim() &&
            !THEMATIC_BREAK.test(line) &&
            !/^ {0,3}(?:>|(?:[-+*]|\d+[.)])[ \t]+)/.test(line) &&
            !/^ {4}|\t/.test(line)
        ) {
            headings.push({
                level: underline[2][0] === "=" ? 1 : 2,
                title: line.trim(),
                startLine: index,
                endLine: index + 2,
                setext: true,
            });
            index += 2;
            continue;
        }

        index++;
    }

    return { eol, lines, headings };
}

function validatedStructure(
    markdown: string,
    lute: LuteJsonRenderer
): { ok: true; structure: HeadingStructure } | { ok: false; message: string } {
    let tree: LuteJsonNode;
    try {
        tree = JSON.parse(lute.RenderJSON(markdown)) as LuteJsonNode;
    } catch (error) {
        return {
            ok: false,
            message: `Lute could not parse this document: ${
                error instanceof Error ? error.message : String(error)
            }`,
        };
    }

    const luteHeadings = (tree.Children ?? []).filter(
        (node) => node.Type === "NodeHeading"
    );
    const structure = scanHeadings(markdown);
    if (
        luteHeadings.length !== structure.headings.length ||
        structure.headings.some(
            (heading, index) => heading.level !== (luteHeadings[index].HeadingLevel ?? 1)
        )
    ) {
        return {
            ok: false,
            message: "The Markdown heading structure could not be mapped safely. No files were changed.",
        };
    }
    return { ok: true, structure };
}

export function headingIndexAtOffset(
    markdown: string,
    offset: number,
    lute: LuteJsonRenderer
): HeadingIndexResult {
    const validated = validatedStructure(markdown, lute);
    if (!validated.ok) return validated;

    const clamped = Math.max(0, Math.min(markdown.length, offset));
    let lineIndex = 0;
    for (let index = 0; index < clamped; index++) {
        if (markdown.charCodeAt(index) === 10) lineIndex++;
    }

    let headingIndex = -1;
    validated.structure.headings.forEach((heading, index) => {
        if (heading.startLine <= lineIndex) headingIndex = index;
    });
    if (headingIndex < 0) {
        return {
            ok: false,
            message: "Place the cursor inside a heading section first.",
        };
    }
    return { ok: true, index: headingIndex };
}

export function extractHeadingSection(
    markdown: string,
    headingIndex: number,
    lute: LuteJsonRenderer,
    titleHint?: string
): ExtractHeadingResult {
    if (!Number.isInteger(headingIndex) || headingIndex < 0) {
        return { ok: false, message: "Place the cursor inside a heading section first." };
    }

    const validated = validatedStructure(markdown, lute);
    if (!validated.ok) return validated;

    const { eol, lines, headings } = validated.structure;
    const target = headings[headingIndex];
    if (!target) {
        return { ok: false, message: "No heading was found at the current position." };
    }

    const nextBoundary = headings.find(
        (heading) => heading.startLine > target.startLine && heading.level <= target.level
    );
    let sectionEnd = nextBoundary?.startLine ?? lines.length;
    while (sectionEnd > target.startLine + 1 && lines[sectionEnd - 1].trim() === "") {
        sectionEnd--;
    }

    const promotion = target.level - 1;
    const replacements = new Map<number, string>();
    const removedLines = new Set<number>();
    for (const heading of headings) {
        if (heading.startLine < target.startLine || heading.startLine >= sectionEnd) continue;
        const level = Math.max(1, heading.level - promotion);
        if (heading.setext) {
            replacements.set(heading.startLine, `${"#".repeat(level)} ${heading.title}`);
            removedLines.add(heading.startLine + 1);
            continue;
        }
        const match = /^( {0,3})#{1,6}(.*)$/.exec(lines[heading.startLine]);
        if (match) {
            replacements.set(
                heading.startLine,
                `${match[1]}${"#".repeat(level)}${match[2]}`
            );
        }
    }

    const promotedLines: string[] = [];
    for (let index = target.startLine; index < sectionEnd; index++) {
        if (removedLines.has(index)) continue;
        promotedLines.push(replacements.get(index) ?? lines[index]);
    }
    const sectionText = `${promotedLines.join(eol)}${eol}`;

    const before = lines.slice(0, target.startLine);
    const after = lines.slice(sectionEnd);
    while (before.length && before[before.length - 1].trim() === "") before.pop();
    while (after.length && after[0].trim() === "") after.shift();
    const beforeText = before.join(eol);
    const afterText = after.join(eol);
    const prefix = beforeText ? `${beforeText}${eol}${eol}` : "";
    const suffix = afterText ? `${eol}${eol}${afterText}` : eol;
    const linkOffset = prefix.length;
    let remainingText = `${prefix}${suffix}`;
    if (
        remainingText.length &&
        /\r?\n$/.test(markdown) &&
        !remainingText.endsWith(eol)
    ) {
        remainingText += eol;
    }

    return {
        ok: true,
        payload: {
            title: titleHint?.trim() || target.title,
            originalLevel: target.level,
            sourceText: markdown,
            remainingText,
            linkOffset,
            sectionText,
        },
    };
}
