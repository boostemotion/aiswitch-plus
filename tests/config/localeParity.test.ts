import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";

// Include every translation file, so adding a locale immediately tests its
// keys, interpolation variables, and rich-text tags against English.
const localeFiles = import.meta.glob<unknown>("../../src/i18n/locales/*.json", {
  eager: true,
  import: "default",
});
const locales = Object.entries(localeFiles)
  .map(([file, tree]) => [path.basename(file, ".json"), tree] as const)
  .filter(([name]) => name !== "en");

function flattenStrings(
  value: unknown,
  path: string[] = [],
  result = new Map<string, string>(),
): Map<string, string> {
  if (typeof value === "string") {
    result.set(path.join("."), value);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      flattenStrings(child, [...path, key], result);
    }
  }
  return result;
}

function variables(value: string): string[] {
  return Array.from(
    value.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g),
    ([, name]) => name,
  );
}

function tags(value: string): string {
  return Array.from(value.matchAll(/<\/?\d+>/g), ([m]) => m)
    .sort()
    .join(" ");
}

const reference = flattenStrings(en);

describe("locale parity", () => {
  it.each(locales)("defines every English key in %s", (_name, tree) => {
    const translations = flattenStrings(tree);
    expect(
      [...reference.keys()].filter((key) => !translations.has(key)),
    ).toEqual([]);
  });

  it.each(locales)("has no keys that English removed in %s", (_name, tree) => {
    const translations = flattenStrings(tree);
    expect(
      [...translations.keys()].filter((key) => !reference.has(key)),
    ).toEqual([]);
  });

  it.each(locales)("keeps every translation non-empty in %s", (_name, tree) => {
    expect(
      [...flattenStrings(tree)]
        .filter(([key, value]) => reference.get(key)?.trim() && !value.trim())
        .map(([key]) => key),
    ).toEqual([]);
  });

  // The check above uses English as the reference, so an emptied English
  // string would slip through it. These placeholders are empty on purpose.
  const intentionallyEmpty = new Set(["providerForm.modelPlaceholder"]);
  it("keeps every English string non-empty", () => {
    expect(
      [...reference]
        .filter(([key, value]) => !value.trim() && !intentionallyEmpty.has(key))
        .map(([key]) => key),
    ).toEqual([]);
  });

  // A few locales use variables English does not (zh passes {{labelSp}}, zh/ja
  // split dates into {{day}}/{{month}}), so a variable is valid when any other
  // locale uses it too. A variable no other locale uses is a typo or a leftover
  // the caller no longer passes, and would render as literal "{{name}}".
  const all = [["en", en] as const, ...locales].map(
    ([name, tree]) => [name, flattenStrings(tree)] as const,
  );
  it.each(locales)("uses only known interpolation variables in %s", (name) => {
    const own = all.find(([n]) => n === name)![1];
    const unknown: string[] = [];
    for (const [key, value] of own) {
      const known = new Set(
        all
          .filter(([n]) => n !== name)
          .flatMap(([, strings]) => variables(strings.get(key) ?? "")),
      );
      for (const variable of variables(value)) {
        if (!known.has(variable)) unknown.push(`${key}: {{${variable}}}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  // These phrasings take different variables than English, and the callers
  // pass all of them. Every other key uses exactly English's variables.
  const ownVariables: Record<string, string[]> = {
    zh: [
      "providerPreset.matchedVersions",
      "prompts.updatedOn",
      "quota.tierLeft",
      "quota.tierUsed",
      "quota.tierUsedUp",
    ],
    "zh-TW": [
      "providerPreset.matchedVersions",
      "prompts.updatedOn",
      "quota.tierLeft",
      "quota.tierUsed",
      "quota.tierUsedUp",
    ],
    ja: ["prompts.updatedOn"],
  };
  it.each(locales)("uses English's interpolation variables in %s", (name) => {
    const own = all.find(([n]) => n === name)![1];
    const exempt = new Set(ownVariables[name] ?? []);
    const key = (value: string) => variables(value).sort().join(" ");
    expect(
      [...own]
        .filter(([k, value]) => {
          const expected = reference.get(k);
          return (
            expected !== undefined &&
            !exempt.has(k) &&
            key(value) !== key(expected)
          );
        })
        .map(([k]) => k),
    ).toEqual([]);
  });

  it.each(locales)("keeps rich-text tags in %s", (_name, tree) => {
    expect(
      [...flattenStrings(tree)]
        .filter(([key, value]) => {
          const expected = reference.get(key);
          return expected !== undefined && tags(value) !== tags(expected);
        })
        .map(([key]) => key),
    ).toEqual([]);
  });
});

// A key the code passes to t() but English lacks renders as the raw key in
// every language. Parity cannot see it, because all locales lack them together.
describe("translation keys used in code", () => {
  const src = path.resolve(__dirname, "../../src");
  // The session reader passes its scoped translator (keys under
  // sessionManager.reader) to helpers as `t`.
  const readerDir = path.join("components", "sessions", "reader");
  const exists = (key: string) =>
    reference.has(key) ||
    reference.has(`${key}_one`) ||
    reference.has(`${key}_other`);

  const literalKeys = (expression: ts.Expression | undefined): string[] => {
    if (!expression) return [];
    if (ts.isParenthesizedExpression(expression)) {
      return literalKeys(expression.expression);
    }
    if (
      ts.isStringLiteral(expression) ||
      ts.isNoSubstitutionTemplateLiteral(expression)
    ) {
      return [expression.text];
    }
    if (ts.isConditionalExpression(expression)) {
      return [
        ...literalKeys(expression.whenTrue),
        ...literalKeys(expression.whenFalse),
      ];
    }
    return [];
  };

  const hasNonEmptyDefaultValue = (argument: ts.Expression | undefined) => {
    if (!argument || !ts.isObjectLiteralExpression(argument)) return false;
    for (const property of argument.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const name =
        ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)
          ? property.name.text
          : undefined;
      if (name !== "defaultValue") continue;
      const value = property.initializer;
      if (
        ts.isStringLiteral(value) ||
        ts.isNoSubstitutionTemplateLiteral(value)
      ) {
        return value.text.trim().length > 0;
      }
      if (ts.isTemplateExpression(value)) {
        return [
          value.head.text,
          ...value.templateSpans.map((span) => span.literal.text),
        ].some((part) => part.trim().length > 0);
      }
      return false;
    }
    return false;
  };

  const isTranslateCall = (expression: ts.Expression) => {
    if (ts.isIdentifier(expression)) return expression.text === "t";
    return (
      ts.isPropertyAccessExpression(expression) &&
      expression.name.text === "t" &&
      ts.isIdentifier(expression.expression) &&
      expression.expression.text === "i18n"
    );
  };

  const hasJsxDefaultValue = (attributes: ts.JsxAttributes) =>
    attributes.properties.some((property) => {
      if (!ts.isJsxAttribute(property)) return false;
      if (
        !ts.isIdentifier(property.name) ||
        property.name.text !== "defaultValue"
      )
        return false;
      const initializer = property.initializer;
      return (
        initializer != null &&
        ts.isStringLiteral(initializer) &&
        initializer.text.trim().length > 0
      );
    });

  it("defines every literal key passed to t() or i18nKey in English", () => {
    const missing: string[] = [];
    let checked = 0;
    const files = readdirSync(src, { recursive: true, encoding: "utf8" });
    for (const file of files.filter((f) => /\.tsx?$/.test(f))) {
      const text = readFileSync(path.join(src, file), "utf8");
      const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const checkKey = (key: string) => {
        if (!key) return;
        checked += 1;
        const scoped = file.startsWith(readerDir)
          ? `sessionManager.reader.${key}`
          : undefined;
        if (!exists(key) && !(scoped && exists(scoped))) {
          missing.push(`${file}: ${key}`);
        }
      };
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && isTranslateCall(node.expression)) {
          const keys = literalKeys(node.arguments[0]);
          if (keys.length > 0 && !hasNonEmptyDefaultValue(node.arguments[1])) {
            for (const key of keys) checkKey(key);
          }
        }
        if (
          ts.isJsxAttribute(node) &&
          ts.isIdentifier(node.name) &&
          node.name.text === "i18nKey" &&
          node.initializer &&
          ts.isStringLiteral(node.initializer) &&
          !hasJsxDefaultValue(node.parent)
        ) {
          checkKey(node.initializer.text);
        }
        node.forEachChild(visit);
      };
      visit(source);
    }
    expect(checked).toBeGreaterThan(1000);
    expect(missing).toEqual([]);
  });
});

// Chinese (or any CJK) text written straight into JSX shows untranslated in
// every other language. UI text goes through t() and the locale files.
describe("UI text in JSX", () => {
  const src = path.resolve(__dirname, "../../src");
  const cjk = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

  // <p>文本</p>, title="文本", {"文本"}
  const jsxString = (node: ts.Node): string | undefined => {
    if (ts.isJsxText(node)) return node.text;
    if (ts.isJsxAttribute(node) && node.initializer) {
      if (ts.isStringLiteral(node.initializer)) return node.initializer.text;
    }
    if (ts.isJsxExpression(node) && node.expression) {
      if (ts.isStringLiteralLike(node.expression)) return node.expression.text;
    }
    return undefined;
  };

  it("has no CJK text in JSX", () => {
    const found: string[] = [];
    const files = readdirSync(src, { recursive: true, encoding: "utf8" });
    for (const file of files.filter((f) => f.endsWith(".tsx"))) {
      const source = ts.createSourceFile(
        file,
        readFileSync(path.join(src, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const visit = (node: ts.Node) => {
        const text = jsxString(node);
        if (text !== undefined && cjk.test(text)) {
          const { line } = source.getLineAndCharacterOfPosition(
            node.getStart(source),
          );
          found.push(`${file}:${line + 1}: ${text.trim()}`);
        }
        node.forEachChild(visit);
      };
      visit(source);
    }
    expect(found).toEqual([]);
  });
});
