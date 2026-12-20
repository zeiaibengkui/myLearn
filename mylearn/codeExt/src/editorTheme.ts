import * as vscode from "vscode";

export type EditorThemeSetting =
    | "auto"
    | "light"
    | "dark"
    | "ant-design"
    | "wechat"
    | "github-dark"
    | "dracula"
    | "nord"
    | "one-dark"
    | "solarized"
    | "warm-light"
    | "dim-light"
    | "monokai"
    | "orange-heart";

export interface EditorTheme {
    uiTheme: "classic" | "dark";
    contentTheme: string;
    contentThemePath: string;
    editorTheme?: string;
    codeTheme: string;
}

function vscodeUsesDarkColors(): boolean {
    const kind = vscode.window.activeColorTheme.kind;
    return kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast;
}

const customDarkThemes = new Set<EditorThemeSetting>([
    "github-dark",
    "dracula",
    "nord",
    "one-dark",
    "monokai",
]);

const customLightThemes = new Set<EditorThemeSetting>([
    "solarized",
    "warm-light",
    "dim-light",
    "orange-heart",
]);

export function resolveEditorTheme(cdn: string, webviewBase: string): EditorTheme {
    const setting = vscode.workspace
        .getConfiguration("mylearn")
        .get<EditorThemeSetting>("editor.theme", "auto");
    const dark = vscodeUsesDarkColors();

    let uiTheme: EditorTheme["uiTheme"] = dark ? "dark" : "classic";
    let contentTheme = dark ? "dark" : "light";
    let contentThemePath = `${cdn}/dist/css/content-theme`;
    let editorTheme: string | undefined;
    let codeTheme = dark ? "github-dark" : "github";

    if (setting === "auto") {
        contentTheme = "vscode";
        contentThemePath = `${webviewBase}/themes/content`;
        editorTheme = "vscode";
    } else if (setting === "light") {
        uiTheme = "classic";
        contentTheme = "light";
        codeTheme = "github";
    } else if (setting === "dark") {
        uiTheme = "dark";
        contentTheme = "dark";
        codeTheme = "github-dark";
    } else if (setting === "ant-design" || setting === "wechat") {
        uiTheme = "classic";
        contentTheme = setting;
        codeTheme = setting === "ant-design" ? "ant-design" : "github";
    } else if (customDarkThemes.has(setting) || customLightThemes.has(setting)) {
        uiTheme = customDarkThemes.has(setting) ? "dark" : "classic";
        contentTheme = setting;
        contentThemePath = `${webviewBase}/themes/content`;
        editorTheme = setting;
        codeTheme =
            setting === "github-dark"
                ? "github-dark"
                : setting === "nord"
                  ? "nord"
                  : setting === "one-dark"
                    ? "atom-one-dark"
                    : setting === "monokai" || setting === "dracula"
                      ? "monokai"
                      : "github";
    }

    return {
        uiTheme,
        contentTheme,
        contentThemePath,
        editorTheme,
        codeTheme,
    };
}
