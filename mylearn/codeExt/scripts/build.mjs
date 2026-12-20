import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

process.chdir(root);

const { build: viteBuild } = await import("vite");
await viteBuild();

await mkdir(path.join(root, "dist", "webview", "vditor"), { recursive: true });
await cp(
    path.join(root, "node_modules", "vditor", "dist"),
    path.join(root, "dist", "webview", "vditor", "dist"),
    { recursive: true }
);

await build({
    entryPoints: [path.join(root, "src", "extension.ts")],
    bundle: true,
    external: ["vscode"],
    format: "cjs",
    platform: "node",
    target: "node20",
    outfile: path.join(root, "dist", "extension.js"),
    sourcemap: true,
});
