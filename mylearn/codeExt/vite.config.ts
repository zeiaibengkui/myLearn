import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
    root: "webview",
    base: "./",
    plugins: [react()],
    build: {
        outDir: "../dist/webview",
        emptyOutDir: true,
        rollupOptions: {
            input: {
                graph: path.resolve("webview/graph.html"),
                editor: path.resolve("webview/editor.html"),
            },
        },
    },
});
