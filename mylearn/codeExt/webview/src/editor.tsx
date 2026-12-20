import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Vditor from "vditor";
import "vditor/dist/index.css";
import vditorIcons from "../../node_modules/vditor/dist/js/icons/ant.js?raw";
import { onHostMessage, postMessage } from "./bridge";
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
    | { type: "format" };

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

        window.addEventListener("keydown", keydown, true);
        document.addEventListener("click", links, true);
        postMessage({ type: "ready" });

        return () => {
            window.clearTimeout(pendingChange.current);
            window.removeEventListener("keydown", keydown, true);
            document.removeEventListener("click", links, true);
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
