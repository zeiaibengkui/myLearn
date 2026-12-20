import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import cytoscape, {
    type Core,
    type ElementDefinition,
} from "cytoscape";
import { onHostMessage, postMessage } from "./bridge";
import "./graph.css";

interface GraphNode {
    id: string;
    label: string;
    kind: "problem" | "note" | "category" | "external";
    group: string;
    degree: number;
    uri?: string;
    externalUrl?: string;
}

interface GraphEdge {
    source: string;
    target: string;
    kind: "group" | "ref";
}

interface GraphSnapshot {
    nodes: GraphNode[];
    edges: GraphEdge[];
    generatedAt: number;
}

type HostMessage =
    | { type: "loading" }
    | { type: "graph"; snapshot: GraphSnapshot }
    | { type: "currentFile"; uri?: string }
    | { type: "error"; message: string };

function palette() {
    const css = getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string) =>
        css.getPropertyValue(name).trim() || fallback;
    return {
        problem: read("--vscode-charts-blue", "#3794ff"),
        note: read("--vscode-charts-purple", "#b180d7"),
        category: read("--vscode-descriptionForeground", "#8b949e"),
        external: read("--vscode-charts-red", "#f14c4c"),
        text: read("--vscode-foreground", "#cccccc"),
        muted: read("--vscode-descriptionForeground", "#8b949e"),
        background: read("--vscode-sideBar-background", "#252526"),
        border: read("--vscode-sideBar-background", "#252526"),
        font: read("--vscode-font-family", "sans-serif"),
    };
}

function graphStyle(): cytoscape.StylesheetJson {
    const colors = palette();
    return [
        {
            selector: "node",
            style: {
                "background-color": "data(color)",
                label: "data(label)",
                color: colors.text,
                "font-size": 9,
                "font-family": colors.font,
                "text-wrap": "ellipsis",
                "text-max-width": "90px",
                "text-valign": "bottom",
                "text-margin-y": 4,
                width: "data(size)",
                height: "data(size)",
                "border-width": 2,
                "border-color": colors.background,
            },
        },
        {
            selector: 'node[kind = "category"]',
            style: {
                shape: "round-rectangle",
                width: "data(width)",
                height: 20,
                color: colors.background,
                "font-size": 9,
                "font-weight": "bold",
                "text-valign": "center",
                "text-margin-y": 0,
                "text-wrap": "ellipsis",
            },
        },
        {
            selector: 'node[kind = "external"]',
            style: {
                shape: "diamond",
                width: 12,
                height: 12,
                color: colors.muted,
            },
        },
        {
            selector: "edge",
            style: {
                width: 1,
                "line-color": colors.muted,
                "curve-style": "bezier",
                opacity: 0.35,
            },
        },
        {
            selector: 'edge[kind = "ref"]',
            style: {
                width: 1.8,
                "line-color": colors.problem,
                "target-arrow-shape": "triangle",
                "target-arrow-color": colors.problem,
                "arrow-scale": 0.7,
                opacity: 0.85,
            },
        },
        {
            selector: ".dim",
            style: { opacity: 0.12 },
        },
        {
            selector: "node:selected",
            style: {
                "border-width": 3,
                "border-color": colors.problem,
            },
        },
        {
            selector: "node.current",
            style: {
                "border-width": 3,
                "border-color": colors.problem,
                "underlay-color": colors.problem,
                "underlay-opacity": 0.16,
                "underlay-padding": 6,
            },
        },
    ];
}

function elementData(snapshot: GraphSnapshot): ElementDefinition[] {
    const colors = palette();
    const nodes: ElementDefinition[] = snapshot.nodes.map((node) => ({
        data: {
            id: node.id,
            label: node.label,
            kind: node.kind,
            color: colors[node.kind],
            size: node.kind === "category" ? 24 : node.kind === "external" ? 12 : 14 + node.degree * 2,
            width: Math.min(110, Math.max(34, [...node.label].length * 7 + 18)),
            uri: node.uri,
            externalUrl: node.externalUrl,
        },
    }));
    const edges: ElementDefinition[] = snapshot.edges.map((edge, index) => ({
        data: {
            id: `e${index}`,
            source: edge.source,
            target: edge.target,
            kind: edge.kind,
        },
    }));
    return [...nodes, ...edges];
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

function focusCurrentFile(graph: Core, currentUri?: string): boolean {
    graph.nodes().removeClass("current");
    if (!currentUri) return false;

    const currentPath = uriPath(currentUri);
    const currentDir = dirname(currentPath);
    const nodes = graph.nodes();
    let match = nodes.filter((node) => node.data("uri") === currentUri);

    if (match.length === 0) {
        match = nodes.filter((node) => {
            const uri = node.data("uri") as string | undefined;
            return uri ? dirname(uriPath(uri)) === currentDir : false;
        });
    }
    if (match.length === 0) return false;

    const node = match[0];
    node.addClass("current").select();
    graph.zoom({
        level: 1.4,
        renderedPosition: { x: graph.width() / 2, y: graph.height() / 2 },
    });
    graph.center(node);
    return true;
}

function GraphSidebar() {
    const host = useRef<HTMLDivElement>(null);
    const cy = useRef<Core | undefined>(undefined);
    const [snapshot, setSnapshot] = useState<GraphSnapshot>();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string>();
    const [showExternal, setShowExternal] = useState(true);
    const [currentUri, setCurrentUri] = useState<string>();

    useEffect(() => {
        const remove = onHostMessage<HostMessage>((message) => {
            if (message.type === "loading") {
                setLoading(true);
                setError(undefined);
            } else if (message.type === "graph") {
                setSnapshot(message.snapshot);
                setLoading(false);
            } else if (message.type === "currentFile") {
                setCurrentUri(message.uri);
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
        cy.current?.destroy();
        const graph = cytoscape({
            container: host.current,
            elements: elementData(snapshot),
            style: graphStyle(),
            minZoom: 0.12,
            maxZoom: 4,
            wheelSensitivity: 0.18,
            layout: {
                name: "cose",
                animate: false,
                randomize: false,
                fit: true,
                padding: 10,
                nodeRepulsion: 4500,
                idealEdgeLength: 55,
                edgeElasticity: 70,
                gravity: 1.2,
            },
        });
        cy.current = graph;
        requestAnimationFrame(() => focusCurrentFile(graph, currentUri));

        graph.on("tap", "node", (event) => {
            const node = event.target;
            const uri = node.data("uri") as string | undefined;
            const externalUrl = node.data("externalUrl") as string | undefined;
            if (uri) postMessage({ type: "openFile", uri });
            else if (externalUrl) postMessage({ type: "openExternal", url: externalUrl });
        });
        graph.on("mouseover", "node", (event) => {
            graph.elements().addClass("dim");
            event.target.removeClass("dim").connectedEdges().removeClass("dim");
            event.target.neighborhood().nodes().removeClass("dim");
            host.current?.classList.add("is-clickable");
        });
        graph.on("mouseout", "node", () => {
            graph.elements().removeClass("dim");
            host.current?.classList.remove("is-clickable");
        });

        const observer = new ResizeObserver(() => graph.resize());
        observer.observe(host.current);
        const themeObserver = new MutationObserver(() => graph.style(graphStyle()));
        themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ["class", "style"],
        });

        return () => {
            observer.disconnect();
            themeObserver.disconnect();
            graph.destroy();
            cy.current = undefined;
        };
    }, [snapshot]);

    useEffect(() => {
        const graph = cy.current;
        if (!graph) return;
        requestAnimationFrame(() => focusCurrentFile(graph, currentUri));
    }, [currentUri]);

    useEffect(() => {
        const graph = cy.current;
        if (!graph) return;
        const external = graph.$('node[kind = "external"]');
        const touching = graph.edges().filter((edge) => {
            const source = graph.getElementById(edge.data("source"));
            const target = graph.getElementById(edge.data("target"));
            return source.data("kind") === "external" || target.data("kind") === "external";
        });
        if (showExternal) {
            external.style("display", "element");
            touching.style("display", "element");
        } else {
            external.style("display", "none");
            touching.style("display", "none");
        }
    }, [showExternal, snapshot]);

    const externalCount = snapshot?.nodes.filter((node) => node.kind === "external").length ?? 0;

    const relayout = () => {
        const graph = cy.current;
        if (!graph) return;
        const layout = graph.layout({
            name: "cose",
            animate: true,
            animationDuration: 250,
            randomize: false,
            fit: true,
            padding: 10,
            nodeRepulsion: 4500,
            idealEdgeLength: 55,
            edgeElasticity: 70,
            gravity: 1.2,
        });
        layout.one("layoutstop", () => focusCurrentFile(graph, currentUri));
        layout.run();
    };

    return (
        <main className="graph-app">
            <header className="graph-toolbar">
                <div className="graph-summary">
                    <strong>{snapshot?.nodes.length ?? 0}</strong> nodes
                    <span>·</span>
                    <strong>{snapshot?.edges.length ?? 0}</strong> links
                </div>
                <div className="graph-actions">
                    {externalCount > 0 && (
                        <button
                            type="button"
                            title={showExternal ? "Hide referenced Luogu problems" : "Show referenced Luogu problems"}
                            onClick={() => setShowExternal((value) => !value)}
                        >
                            {showExternal ? "− ext" : "+ ext"}
                        </button>
                    )}
                    <button type="button" title="Fit graph" onClick={() => cy.current?.fit(undefined, 12)}>
                        Fit
                    </button>
                    <button
                        type="button"
                        title="Focus the active file"
                        disabled={!currentUri}
                        onClick={() => cy.current && focusCurrentFile(cy.current, currentUri)}
                    >
                        Focus
                    </button>
                    <button type="button" title="Re-layout graph" onClick={relayout}>
                        Layout
                    </button>
                    <button type="button" title="Refresh graph" onClick={() => postMessage({ type: "refresh" })}>
                        Refresh
                    </button>
                </div>
            </header>
            {loading && <p className="graph-message">Building graph…</p>}
            {error && <p className="graph-error">{error}</p>}
            {!loading && !error && snapshot?.nodes.length === 0 && (
                <p className="graph-message">No Markdown notes found in this workspace.</p>
            )}
            <div ref={host} className="graph-canvas" />
            <footer className="graph-legend">
                <span data-kind="problem">problem</span>
                <span data-kind="note">note</span>
                <span data-kind="category">group</span>
                {externalCount > 0 && <span data-kind="external">Luogu</span>}
            </footer>
        </main>
    );
}

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <GraphSidebar />
    </StrictMode>
);
