import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "d3-transition";
import type { ParseResult } from "@markmap/parse";
import { mathContent } from "@markmap/plugin-math";
import { defaultContentPlugins } from "@markmap/render";
import { Markmap, resolveViewOptions, type ViewOptions } from "@markmap/view";
import { onHostMessage, postMessage } from "./bridge";
import "./graph.css";

type MindmapNode = ParseResult["root"];

interface GraphFile {
    nodeId: string;
    uri: string;
    title: string;
}

interface GraphSnapshot {
    mindmap: MindmapNode;
    files: GraphFile[];
    generatedAt: number;
}

type HostMessage =
    | { type: "loading" }
    | { type: "graph"; snapshot: GraphSnapshot }
    | { type: "currentFile"; uri?: string }
    | { type: "error"; message: string };

const BRANCH_COLORS = [
    "#f08c4a",
    "#4ea5cf",
    "#d2ce73",
    "#43c6cf",
    "#efc55a",
    "#f35b76",
    "#8d7feb",
    "#5fa8e8",
    "#79cf76",
    "#d47bd5",
];

function isDarkTheme(): boolean {
    return (
        document.body.classList.contains("vscode-dark") ||
        document.body.classList.contains("vscode-high-contrast")
    );
}

function graphOptions(): ViewOptions {
    const { options } = resolveViewOptions(
        {
            plugins: [...defaultContentPlugins, mathContent],
        },
        {
            theme: "classic",
            layout: "tree",
            colorScheme: isDarkTheme() ? "dark" : "light",
            color: BRANCH_COLORS,
            foldLevel: 1,
            levelGap: 66,
            siblingGap: 5,
            fitPadding: 16,
            fitMaxScale: 1.1,
            maxScale: 3.5,
            duration: 240,
        }
    );
    return options;
}

function collectNodes(
    node: MindmapNode,
    nodes = new Map<string, MindmapNode>()
): Map<string, MindmapNode> {
    nodes.set(node.id, node);
    for (const child of node.children) collectNodes(child, nodes);
    return nodes;
}

function uriPath(uri: string): string {
    try {
        return decodeURIComponent(new URL(uri).pathname);
    } catch {
        return uri;
    }
}

function dirname(pathname: string): string {
    return pathname.slice(0, pathname.lastIndexOf("/")) || "/";
}

function matchingFile(snapshot: GraphSnapshot, currentUri?: string): GraphFile | undefined {
    if (!currentUri) return undefined;
    const exact = snapshot.files.find((file) => file.uri === currentUri);
    if (exact) return exact;
    const currentDir = dirname(uriPath(currentUri));
    return snapshot.files.find((file) => dirname(uriPath(file.uri)) === currentDir);
}

function focusFile(
    map: Markmap,
    snapshot: GraphSnapshot,
    currentUri?: string
): void {
    const file = matchingFile(snapshot, currentUri);
    if (!file) return;
    map.expandAll(file.nodeId);
    map.focusNode(file.nodeId, { scale: 0.82, animate: true });
}

function GraphSidebar() {
    const host = useRef<SVGSVGElement>(null);
    const map = useRef<Markmap | undefined>(undefined);
    const snapshotRef = useRef<GraphSnapshot | undefined>(undefined);
    const currentUriRef = useRef<string | undefined>(undefined);
    const [snapshot, setSnapshot] = useState<GraphSnapshot>();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string>();

    useEffect(() => {
        const remove = onHostMessage<HostMessage>((message) => {
            if (message.type === "loading") {
                setLoading(true);
                setError(undefined);
            } else if (message.type === "graph") {
                snapshotRef.current = message.snapshot;
                setSnapshot(message.snapshot);
                setLoading(false);
            } else if (message.type === "currentFile") {
                currentUriRef.current = message.uri;
                if (map.current && snapshotRef.current) {
                    requestAnimationFrame(() =>
                        focusFile(map.current!, snapshotRef.current!, message.uri)
                    );
                }
            } else if (message.type === "error") {
                setError(message.message);
                setLoading(false);
            }
        });
        postMessage({ type: "ready" });
        return remove;
    }, []);

    useEffect(() => {
        if (!host.current || !snapshot) return;
        map.current?.destroy();
        const instance = Markmap.create(host.current, snapshot.mindmap, graphOptions());
        map.current = instance;
        const nodes = collectNodes(snapshot.mindmap);
        const normalizeLinks = () => {
            host.current?.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]').forEach((link) => {
                if ((link.getAttribute("href") ?? "").startsWith("#")) {
                    link.removeAttribute("target");
                }
            });
        };
        instance.on("render", normalizeLinks);
        normalizeLinks();

        const intercept = (event: MouseEvent) => {
            const target = instance.hitAt(...instance.layoutPoint(event.clientX, event.clientY));
            if (target?.kind !== "link") return;

            const node = target.nodeId ? nodes.get(target.nodeId) : undefined;
            const uri =
                node && typeof node.data.mylearnUri === "string"
                    ? node.data.mylearnUri
                    : undefined;
            if (uri) {
                event.preventDefault();
                event.stopImmediatePropagation();
                postMessage({ type: "openFile", uri });
                return;
            }
            if (/^https?:\/\//i.test(target.href)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                postMessage({ type: "openExternal", url: target.href });
            }
        };

        host.current.addEventListener("click", intercept, true);

        requestAnimationFrame(() => {
            focusFile(instance, snapshot, currentUriRef.current);
        });

        const themeObserver = new MutationObserver(() => {
            instance.setOptions(graphOptions());
        });
        themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ["class", "style"],
        });

        return () => {
            themeObserver.disconnect();
            host.current?.removeEventListener("click", intercept, true);
            instance.destroy();
            map.current = undefined;
        };
    }, [snapshot]);

    const nodeCount = snapshot ? collectNodes(snapshot.mindmap).size : 0;

    return (
        <main className="graph-app">
            <header className="graph-toolbar">
                <div className="graph-summary">
                    <strong>{snapshot?.files.length ?? 0}</strong> files
                    <span>·</span>
                    <strong>{nodeCount}</strong> nodes
                </div>
                <div className="graph-actions">
                    <button type="button" title="Zoom in" onClick={() => map.current?.zoomIn()}>
                        ＋
                    </button>
                    <button type="button" title="Zoom out" onClick={() => map.current?.zoomOut()}>
                        －
                    </button>
                    <button type="button" title="Fit map" onClick={() => map.current?.fit()}>
                        Fit
                    </button>
                    <button
                        type="button"
                        title="Collapse to group branches"
                        onClick={() => map.current?.foldToLevel(1)}
                    >
                        Fold
                    </button>
                    <button
                        type="button"
                        title="Unfold all branches"
                        onClick={() => map.current?.expandAll()}
                    >
                        Unfold
                    </button>
                    <button type="button" title="Refresh graph" onClick={() => postMessage({ type: "refresh" })}>
                        Refresh
                    </button>
                </div>
            </header>
            {loading && <p className="graph-message">Building mind map…</p>}
            {error && <p className="graph-error">{error}</p>}
            {!loading && !error && snapshot?.files.length === 0 && (
                <p className="graph-message">No Markdown notes found in this workspace.</p>
            )}
            <div className="graph-canvas">
                <svg ref={host} className="graph-map" aria-label="myLearn Markmap" />
            </div>
            <footer className="graph-legend">
                <span>H1 file roots</span>
                <span>nested headings</span>
                <span>paragraph notes</span>
            </footer>
        </main>
    );
}

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <GraphSidebar />
    </StrictMode>
);
