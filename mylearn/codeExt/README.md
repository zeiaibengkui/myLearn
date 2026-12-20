# myLearn VS Code Extension

This extension adds a native view under the **myLearn** Activity Bar item and
an editor-tab graph:

- **Knowledge Base** — a native VS Code file tree for `problems/` and `notes/`,
  with native Add File and Add Folder title actions.
- **Graph** — a full-size Markmap editor tab generated from every file's H1 and
  nested Markdown headings/list items. Open it with the graph icon in the file
  tree title bar or the **myLearn: Open Graph** command. Paragraph notes
  appear as Markmap note dots, and `$...$` formulas render as MathJax SVG.

It also contributes an optional **myLearn Markdown Editor** backed by
[Vditor](https://github.com/Vanessa219/vditor). VS Code remains the document
owner, so normal saves, undo/redo, hot exit and source control continue to work.

## Development

```bash
cd mylearn/codeExt
pnpm install
pnpm run typecheck
pnpm run compile
```

Open this folder in VS Code and press `F5` to start the Extension Development
Host. Open a myLearn knowledge base folder, then use the myLearn Activity Bar
icon.

Markdown files can be opened with the editor from the tree, or with:

```text
myLearn: Open Markdown in myLearn Editor
```

The custom editor is registered with `priority: "option"`, so it does not
replace VS Code's normal Markdown editor by default.

Settings:

- `mylearn.editor.mode` defaults to `ir` (instant rendering).
- `mylearn.editor.theme` includes `auto`, `light`, `dark`, `ant-design`,
  `wechat`, `github-dark`, `dracula`, `nord`, `one-dark`, `solarized`,
  `warm-light`, `dim-light`, `monokai`, and `orange-heart`. `auto` follows the
  active VS Code color theme. `auto` maps the live VS Code webview theme
  variables into the Vditor interface and Markdown preview, so it follows the
  active workbench theme rather than only its light/dark mode.

The Graph tab starts with group branches collapsed. It follows the active
file, expands that file's heading branch, and focuses its H1 node
automatically.

Add File and Add Folder use the selected tree folder. If a file is selected,
the new item is created in its parent directory; with no selection, the active
file's directory or the knowledge base's `notes/` directory is used.

## Lute Markdown formatting

The editor provides **Format Markdown with Lute** in the editor title bar,
command palette, and Vditor toolbar. Formatting is applied as a normal VS Code
workspace edit, so it participates in the document undo stack.

- `mylearn.format.autoSpace` adds spacing between Chinese and Latin text.
- `mylearn.format.fixTermTypo` corrects common technology term casing.

Lute runs inside the Vditor webview and requires no external executable or
network connection.

## Package

```bash
pnpm run package
```

This writes a `.vsix` file in the project directory.
