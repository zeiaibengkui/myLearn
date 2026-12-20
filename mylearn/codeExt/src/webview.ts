import * as vscode from "vscode";

function contentSecurityPolicy(webview: vscode.Webview): string {
    return [
        "default-src 'none'",
        `img-src ${webview.cspSource} data: https:`,
        `font-src ${webview.cspSource} data:`,
        `style-src ${webview.cspSource} 'unsafe-inline'`,
        `script-src ${webview.cspSource} 'unsafe-inline' 'unsafe-eval'`,
        `worker-src ${webview.cspSource} blob:`,
        "connect-src https:",
    ].join("; ");
}

export async function loadWebviewHtml(
    webview: vscode.Webview,
    extensionUri: vscode.Uri,
    page: "graph.html" | "editor.html"
): Promise<string> {
    const webviewRoot = vscode.Uri.joinPath(extensionUri, "dist", "webview");
    const htmlUri = vscode.Uri.joinPath(webviewRoot, page);
    const bytes = await vscode.workspace.fs.readFile(htmlUri);
    let html = new TextDecoder().decode(bytes);

    html = html.replace(
        /(src|href)="(\.\/[^"]+)"/g,
        (_match, attribute: string, relativePath: string) => {
            const asset = vscode.Uri.joinPath(webviewRoot, relativePath.slice(2));
            return `${attribute}="${webview.asWebviewUri(asset)}"`;
        }
    );

    const csp =
        `<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(webview)}">`;
    return html.replace("<head>", `<head>\n    ${csp}`);
}
