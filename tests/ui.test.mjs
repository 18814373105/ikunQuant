import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

test("业务视图通过项目内的 shadcn/ui 组件使用交互控件", () => {
  const problems = [];
  const controls = new Set([
    "a",
    "button",
    "dialog",
    "input",
    "select",
    "textarea",
    "table",
    "details",
    "summary",
    "progress",
    "hr",
  ]);
  const root = new URL("../src/", import.meta.url);
  for (const name of readdirSync(root, { recursive: true })) {
    if (!name.endsWith(".tsx") || /^components[\\/]ui[\\/]/.test(name)) continue;
    const file = ts.createSourceFile(
      name,
      readFileSync(new URL(name, root), "utf8"),
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TSX,
    );
    function visit(node) {
      if (ts.isImportDeclaration(node)) {
        const path = node.moduleSpecifier.text;
        if (/^(radix-ui|cmdk|@radix-ui\/)/.test(path))
          problems.push(name + " 直接依赖 " + path);
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(file);
        const customAction =
          /^[a-z]/.test(tag) &&
          node.attributes.properties.some(
            (a) =>
              a.name &&
              /^on(Click|Key|Pointer|Mouse)/.test(a.name.getText(file)),
          );
        if (controls.has(tag) || customAction) {
          const { line } = file.getLineAndCharacterOfPosition(
            node.getStart(file),
          );
          problems.push(name + ":" + (line + 1) + " <" + tag + ">");
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  assert.deepEqual(problems, []);
});
