import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Vditor from "vditor";
import "vditor/dist/index.css";
import vditorIcons from "../../node_modules/vditor/dist/js/icons/ant.js?raw";
import { onHostMessage, postMessage } from "./bridge";
import {
    extractHeadingSection,
    type LuteJsonRenderer,
} from "../../shared/headingRefactor";
import "./editor.css";
import "./themes.css";

type EditorMode = "sv" | "ir" | "wysiwyg";

interface EditorTheme {
    uiTheme: "classic" | "dark";
    contentTheme: string;
    contentThemePath: string;
    editorTheme?: string;
    codeTheme: string;
}

interface FormatOptions {
    autoSpace: boolean;
    fixTermTypo: boolean;
}

interface LuteFormatter {
    FormatStr(name: string, markdown: string): string;
    SetAutoSpace?(enable: boolean): void;
    SetFixTermTypo?(enable: boolean): void;
}

type HostMessage =
    | {
          type: "init";
          text: string;
          mode: EditorMode;
          cdn: string;
          theme: EditorTheme;
          formatOptions: FormatOptions;
      }
    | { type: "setValue"; text: string }
    | { type: "saved" }
    | { type: "theme"; theme: EditorTheme }
    | { type: "formatOptions"; options: FormatOptions }
    | { type: "format" }
    | { type: "extractHeading" };

function editorRoot(instance: Vditor): HTMLElement {
    switch (instance.vditor.currentMode) {
        case "sv":
            return instance.vditor.sv!.element;
        case "wysiwyg":
            return instance.vditor.wysiwyg!.element;
        default:
            return instance.vditor.ir!.element;
    }
}

function headingElements(instance: Vditor, root: HTMLElement): HTMLElement[] {
    if (instance.vditor.currentMode === "sv") {
        const markers = Array.from(
            root.querySelectorAll<HTMLElement>(".vditor-sv__marker--heading")
        );
        return markers.filter((marker) => {
            let previous = marker.previousSibling;
            while (previous) {
                if (
                    previous instanceof Element &&
                    previous.getAttribute("data-type") === "newline"
                ) {
                    break;
                }
                if (
                    previous instanceof Element &&
                    /^(?:blockquote|li|task|padding)-marker$/.test(
                        previous.getAttribute("data-type") ?? ""
                    )
                ) {
                    return false;
                }
                previous = previous.previousSibling;
            }
            return true;
        });
    }
    return Array.from(root.children).filter(
        (child): child is HTMLElement =>
            child instanceof HTMLElement && /^H[1-6]$/.test(child.tagName)
    );
}

function headingTitle(heading: HTMLElement, mode: EditorMode): string {
    if (mode === "sv") {
        let value = "";
        let sibling = heading.nextSibling;
        while (sibling) {
            if (
                sibling instanceof Element &&
                sibling.getAttribute("data-type") === "newline"
            ) {
                break;
            }
            value += sibling.textContent ?? "";
            sibling = sibling.nextSibling;
        }
        return value.replace(/[*_`~]/g, "").trim() || "Untitled";
    }

    const clone = heading.cloneNode(true) as HTMLElement;
    clone
        .querySelectorAll(
            ".vditor-ir__marker--heading, [data-type='heading-marker']"
        )
        .forEach((marker) => marker.remove());
    return clone.textContent?.replace(/[*_`~]/g, "").trim() || "Untitled";
}

function activeHeading(
    instance: Vditor,
    savedRange?: Range
): { index: number; title: string } | undefined {
    const root = editorRoot(instance);
    const selection = window.getSelection();
    const currentRange =
        selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
    const range =
        currentRange &&
        root.contains(currentRange.startContainer) &&
        root.contains(currentRange.endContainer)
            ? currentRange
            : savedRange;
    if (!range || !root.contains(range.startContainer)) return undefined;

    const headings = headingElements(instance, root);
    if (headings.length === 0) return undefined;

    let index = -1;
    if (instance.vditor.currentMode !== "sv") {
        const startElement =
            range.startContainer instanceof Element
                ? range.startContainer
                : range.startContainer.parentElement;
        const closest = startElement?.closest("h1, h2, h3, h4, h5, h6");
        if (closest) index = headings.indexOf(closest as HTMLElement);
    }

    if (index === -1) {
        let reference: Node = range.startContainer;
        if (reference === root) {
            const previous = root.childNodes[Math.max(0, range.startOffset - 1)];
            if (!previous) return undefined;
            reference = previous;
        }
        headings.forEach((heading, headingIndex) => {
            if (
                heading === reference ||
                heading.contains(reference) ||
                (heading.compareDocumentPosition(reference) &
                    Node.DOCUMENT_POSITION_FOLLOWING) !==
                    0
            ) {
                index = headingIndex;
            }
        });
    }

    if (index < 0) return undefined;
    return {
        index,
        title: headingTitle(headings[index], instance.vditor.currentMode),
    };
}

function ensureVditorIcons(): void {
    if (document.getElementById("vditorIconScript")) return;
    const script = document.createElement("script");
    script.id = "vditorIconScript";
    script.textContent = vditorIcons;
    document.head.appendChild(script);
}

function MarkdownEditor() {
    const host = useRef<HTMLDivElement>(null);
    const editor = useRef<Vditor | undefined>(undefined);
    const lastEditorRange = useRef<Range | undefined>(undefined);
    const applyingExternalValue = useRef(false);
    const pendingChange = useRef<number | undefined>(undefined);
    const formatOptions = useRef<FormatOptions>({
        autoSpace: true,
        fixTermTypo: true,
    });
    const [status, setStatus] = useState<"loading" | "saved" | "modified">("loading");

    const applyTheme = (theme: EditorTheme) => {
        if (theme.editorTheme) {
            document.documentElement.dataset.mylearnTheme = theme.editorTheme;
        } else {
            delete document.documentElement.dataset.mylearnTheme;
        }
    };

    const flush = () => {
        if (!editor.current || applyingExternalValue.current) return;
        window.clearTimeout(pendingChange.current);
        pendingChange.current = undefined;
        postMessage({ type: "change", text: editor.current.getValue() });
    };

    const formatWithLute = () => {
        if (!editor.current) return;
        try {
            const lute = editor.current.vditor.lute as unknown as LuteFormatter;
            lute.SetAutoSpace?.(formatOptions.current.autoSpace);
            lute.SetFixTermTypo?.(formatOptions.current.fixTermTypo);
            const current = editor.current.getValue();
            const formatted = lute.FormatStr("", current);
            if (formatted === current) return;

            applyingExternalValue.current = true;
            editor.current.setValue(formatted, false);
            applyingExternalValue.current = false;
            setStatus("modified");
            postMessage({ type: "change", text: formatted });
        } catch (error) {
            postMessage({
                type: "formatError",
                message: error instanceof Error ? error.message : String(error),
            });
        }
    };

    const extractHeading = () => {
        const instance = editor.current;
        if (!instance) return;
        const target = activeHeading(instance, lastEditorRange.current);
        if (!target) {
            instance.tip("Place the cursor inside a heading section first.", 2600);
            return;
        }
        const result = extractHeadingSection(
            instance.getValue(),
            target.index,
            instance.vditor.lute as unknown as LuteJsonRenderer,
            target.title
        );
        if (!result.ok) {
            instance.tip(result.message, 3600);
            return;
        }
        postMessage({ type: "extractHeading", payload: result.payload });
    };

    useEffect(() => {
        const remove = onHostMessage<HostMessage>((message) => {
            if (message.type === "init" && host.current && !editor.current) {
                formatOptions.current = message.formatOptions;
                applyTheme(message.theme);
                ensureVditorIcons();
                const instance = new Vditor(host.current, {
                    cdn: message.cdn,
                    mode: message.mode,
                    value: message.text,
                    height: "100%",
                    cache: { enable: false },
                    theme: message.theme.uiTheme,
                    preview: {
                        theme: {
                            current: message.theme.contentTheme,
                            path: message.theme.contentThemePath,
                        },
                        hljs: {
                            style: message.theme.codeTheme,
                        },
                    },
                    toolbar: [
                        "headings",
                        "bold",
                        "italic",
                        "strike",
                        "|",
                        "link",
                        "list",
                        "ordered-list",
                        "check",
                        "quote",
                        "|",
                        "table",
                        "code",
                        "inline-code",
                        "|",
                        "undo",
                        "redo",
                        "|",
                        "edit-mode",
                        "both",
                        "preview",
                        "fullscreen",
                        "outline",
                        "|",
                        {
                            name: "lute-format",
                            tip: "Format Markdown with Lute",
                            icon:
                                '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m15 4 5 5"/><path d="M3 21h18"/><path d="M7 17 3 21l4-1 11-11-3-3L7 17Z"/><path d="M14 8h6v2h-6z"/></svg>',
                            click: formatWithLute,
                        },
                        {
                            name: "extract-heading",
                            tip: "Extract heading section to file",
                            icon:
                                '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h7"/><path d="M7.5 6v12"/><path d="M4 18h7"/><path d="M13 11h7"/><path d="m17 8 3 3-3 3"/></svg>',
                            click: extractHeading,
                        },
                    ],
                    input: () => {
                        if (applyingExternalValue.current) return;
                        setStatus("modified");
                        window.clearTimeout(pendingChange.current);
                        pendingChange.current = window.setTimeout(flush, 140);
                    },
                    after: () => {
                        editor.current = instance;
                        setStatus("saved");
                    },
                });
                editor.current = instance;
                setStatus("saved");
            } else if (message.type === "setValue" && editor.current) {
                const current = editor.current.getValue();
                if (current !== message.text) {
                    applyingExternalValue.current = true;
                    editor.current.setValue(message.text, true);
                    applyingExternalValue.current = false;
                }
            } else if (message.type === "saved") {
                setStatus("saved");
            } else if (message.type === "theme" && editor.current) {
                applyTheme(message.theme);
                editor.current.setTheme(
                    message.theme.uiTheme,
                    message.theme.contentTheme,
                    message.theme.codeTheme,
                    message.theme.contentThemePath
                );
            } else if (message.type === "formatOptions") {
                formatOptions.current = message.options;
            } else if (message.type === "format") {
                formatWithLute();
            } else if (message.type === "extractHeading") {
                extractHeading();
            }
        });

        const keydown = (event: KeyboardEvent) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                flush();
                postMessage({ type: "save" });
            }
        };

        const links = (event: MouseEvent) => {
            const anchor = (event.target as Element | null)?.closest("a");
            const href = anchor?.getAttribute("href");
            if (!href || !/^https?:\/\//i.test(href)) return;
            event.preventDefault();
            postMessage({ type: "openExternal", url: href });
        };

        const selectionHandler = () => {
            const instance = editor.current;
            if (!instance) return;
            const selection = window.getSelection();
            if (!selection || selection.rangeCount === 0) return;
            const root = editorRoot(instance);
            const range = selection.getRangeAt(0);
            if (root.contains(range.startContainer) && root.contains(range.endContainer)) {
                lastEditorRange.current = range.cloneRange();
            }
        };

        window.addEventListener("keydown", keydown, true);
        document.addEventListener("click", links, true);
        document.addEventListener("selectionchange", selectionHandler);
        postMessage({ type: "ready" });

        return () => {
            window.clearTimeout(pendingChange.current);
            window.removeEventListener("keydown", keydown, true);
            document.removeEventListener("click", links, true);
            document.removeEventListener("selectionchange", selectionHandler);
            remove();
            editor.current?.destroy();
            editor.current = undefined;
        };
    }, []);

    return (
        <main className="editor-app">
            <div ref={host} className="editor-host" />
            <div className="editor-status" data-state={status}>
                <span className="editor-status-dot" />
                {status === "loading" ? "Loading…" : status === "saved" ? "Saved" : "Modified"}
                <span className="editor-status-hint">Ctrl/⌘ S</span>
            </div>
        </main>
    );
}

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <MarkdownEditor />
    </StrictMode>
);
