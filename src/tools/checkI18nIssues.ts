import { z } from "zod/v3";
import { promises as fs } from "node:fs";
import path from "node:path";
import ts from "typescript";

export const checkI18nIssuesSchema = {
  rootDir: z.string().optional(),
  localeDir: z.string().default("src/locales"),
  defaultLocale: z.string().default("en"),
  checkHardcodedText: z.boolean().default(true),
  checkMissingKeys: z.boolean().default(true),
  checkUnusedKeys: z.boolean().default(true),
  include: z.array(z.string()).default(["src/**/*.{ts,tsx,js,jsx}"]),
  exclude: z
    .array(z.string())
    .default(["**/*.test.*", "**/*.spec.*", "**/node_modules/**", "**/dist/**"]),
};

export type CheckI18nIssuesInput = {
  rootDir?: string;
  localeDir?: string;
  defaultLocale?: string;
  checkHardcodedText?: boolean;
  checkMissingKeys?: boolean;
  checkUnusedKeys?: boolean;
  include?: string[];
  exclude?: string[];
};

export type CheckI18nIssuesOutput = {
  localeDir: string;
  locales: string[];
  missingKeys: Array<{
    locale: string;
    key: string;
    basedOn: string;
  }>;
  hardcodedTexts: Array<{
    file: string;
    text: string;
    line?: number;
  }>;
  unusedKeys: Array<{
    locale: string;
    key: string;
  }>;
  summary: string;
};

export async function checkI18nIssues(
  input: CheckI18nIssuesInput
): Promise<CheckI18nIssuesOutput> {
  const rootDir = path.resolve(input.rootDir ?? process.cwd());
  const localeDir = input.localeDir ?? "src/locales";
  const absoluteLocaleDir = path.resolve(rootDir, localeDir);
  const defaultLocale = input.defaultLocale ?? "en";
  const checkHardcodedText = input.checkHardcodedText ?? true;
  const checkMissingKeys = input.checkMissingKeys ?? true;
  const checkUnusedKeys = input.checkUnusedKeys ?? true;
  const include = input.include ?? ["src/**/*.{ts,tsx,js,jsx}"];
  const exclude = input.exclude ?? [
    "**/*.test.*",
    "**/*.spec.*",
    "**/node_modules/**",
    "**/dist/**",
  ];

  const localeFiles = await readLocaleFiles(absoluteLocaleDir);
  const locales = [...localeFiles.keys()].sort();
  const defaultMessages = localeFiles.get(defaultLocale);

  if (!defaultMessages) {
    throw new Error(`Default locale "${defaultLocale}" not found in ${localeDir}.`);
  }

  const sourceFiles = await listSourceFiles(rootDir, include, exclude);
  const sourceContents = await Promise.all(
    sourceFiles.map(async (file) => ({
      file,
      text: await fs.readFile(path.join(rootDir, file), "utf8"),
    }))
  );
  const scanSourceContents = sourceContents.filter((sourceContent) => !hasFileIgnore(sourceContent.text));
  const usedKeys = collectUsedKeys(sourceContents);

  const missingKeys = checkMissingKeys
    ? collectMissingKeys(localeFiles, defaultLocale, defaultMessages)
    : [];
  const hardcodedTexts = checkHardcodedText ? collectHardcodedTexts(scanSourceContents) : [];
  const unusedKeys = checkUnusedKeys ? collectUnusedKeys(localeFiles, usedKeys) : [];
  const summary = buildSummary({
    locales,
    missingKeysCount: missingKeys.length,
    hardcodedTextsCount: hardcodedTexts.length,
    unusedKeysCount: unusedKeys.length,
  });

  return {
    localeDir,
    locales,
    missingKeys,
    hardcodedTexts,
    unusedKeys,
    summary,
  };
}

type LocaleMessages = Map<string, string>;

type SourceContent = {
  file: string;
  text: string;
};

async function readLocaleFiles(localeDir: string): Promise<Map<string, LocaleMessages>> {
  if (!(await exists(localeDir))) {
    throw new Error(`Locale directory not found: ${localeDir}`);
  }

  const entries = await fs.readdir(localeDir, { withFileTypes: true });
  const jsonFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => entry.name);

  const locales = new Map<string, LocaleMessages>();

  for (const fileName of jsonFiles) {
    const locale = path.basename(fileName, ".json");
    const filePath = path.join(localeDir, fileName);
    const text = await fs.readFile(filePath, "utf8");

    try {
      const data = JSON.parse(text) as unknown;
      locales.set(locale, flattenLocaleObject(data));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to parse locale file ${filePath}: ${message}`);
    }
  }

  return locales;
}

function flattenLocaleObject(value: unknown, prefix = "", result = new Map<string, string>()) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    if (prefix) {
      result.set(prefix, String(value));
    }

    return result;
  }

  for (const [key, nestedValue] of Object.entries(value)) {
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    flattenLocaleObject(nestedValue, nextPrefix, result);
  }

  return result;
}

async function listSourceFiles(
  rootDir: string,
  include: string[],
  exclude: string[]
): Promise<string[]> {
  const allFiles = await walk(rootDir);

  return allFiles
    .map((file) => toPosix(path.relative(rootDir, file)))
    .filter((file) => include.some((pattern) => matchesGlob(file, pattern)))
    .filter((file) => !exclude.some((pattern) => matchesGlob(file, pattern)))
    .sort();
}

async function walk(dir: string): Promise<string[]> {
  if (!(await exists(dir))) {
    return [];
  }

  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }

      files.push(...(await walk(fullPath)));
      continue;
    }

    if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

function collectUsedKeys(sourceContents: SourceContent[]): Set<string> {
  const usedKeys = new Set<string>();

  for (const sourceContent of sourceContents.filter((content) => !hasFileIgnore(content.text))) {
    const sourceFile = createSourceFile(sourceContent);
    const stringConstants = collectStringConstants(sourceFile);
    const ignoredLines = collectIgnoredLines(sourceFile);

    visit(sourceFile, (node) => {
      if (isIgnoredNode(sourceFile, node, ignoredLines)) {
        return;
      }

      if (ts.isCallExpression(node)) {
        collectCallExpressionKey(node, stringConstants, usedKeys);
      }

      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        const tagName = node.tagName.getText(sourceFile);

        if (tagName === "Trans") {
          const i18nKey = getJsxStringAttribute(node.attributes, "i18nKey");

          if (i18nKey) {
            usedKeys.add(i18nKey);
          }
        }
      }
    });
  }

  return usedKeys;
}

function collectMissingKeys(
  localeFiles: Map<string, LocaleMessages>,
  defaultLocale: string,
  defaultMessages: LocaleMessages
): CheckI18nIssuesOutput["missingKeys"] {
  const missingKeys: CheckI18nIssuesOutput["missingKeys"] = [];

  for (const [locale, messages] of [...localeFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (locale === defaultLocale) {
      continue;
    }

    for (const key of [...defaultMessages.keys()].sort()) {
      if (!messages.has(key)) {
        missingKeys.push({ locale, key, basedOn: defaultLocale });
      }
    }
  }

  return missingKeys;
}

function collectUnusedKeys(
  localeFiles: Map<string, LocaleMessages>,
  usedKeys: Set<string>
): CheckI18nIssuesOutput["unusedKeys"] {
  const unusedKeys: CheckI18nIssuesOutput["unusedKeys"] = [];

  for (const [locale, messages] of [...localeFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    for (const key of [...messages.keys()].sort()) {
      if (!usedKeys.has(key)) {
        unusedKeys.push({ locale, key });
      }
    }
  }

  return unusedKeys;
}

function collectHardcodedTexts(
  sourceContents: SourceContent[]
): CheckI18nIssuesOutput["hardcodedTexts"] {
  const hardcodedTexts: CheckI18nIssuesOutput["hardcodedTexts"] = [];

  for (const sourceContent of sourceContents) {
    const sourceFile = createSourceFile(sourceContent);
    const ignoredLines = collectIgnoredLines(sourceFile);

    visit(sourceFile, (node) => {
      if (isIgnoredNode(sourceFile, node, ignoredLines)) {
        return;
      }

      if (ts.isJsxText(node)) {
        addHardcodedText(sourceContent.file, sourceFile, node, node.getText(sourceFile), hardcodedTexts);
        return;
      }

      if (ts.isJsxExpression(node) && node.expression && isStringLike(node.expression)) {
        addHardcodedText(
          sourceContent.file,
          sourceFile,
          node.expression,
          getStringLikeText(node.expression),
          hardcodedTexts
        );
        return;
      }

      if (ts.isJsxAttribute(node) && isVisibleTextAttribute(node)) {
        const value = node.initializer;

        if (value && ts.isStringLiteral(value)) {
          addHardcodedText(sourceContent.file, sourceFile, value, value.text, hardcodedTexts);
        }
      }
    });
  }

  return hardcodedTexts;
}

function createSourceFile({ file, text }: SourceContent): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, getScriptKind(file));
}

function hasFileIgnore(text: string): boolean {
  return /^\s*(?:\/\*+\s*i18n-ignore-file\s*\*+\/|\/\/\s*i18n-ignore-file\b)/.test(text);
}

function collectIgnoredLines(sourceFile: ts.SourceFile): Set<number> {
  const ignoredLines = new Set<number>();
  const text = sourceFile.getFullText();
  const comments = getIgnoreComments(text);

  for (const comment of comments) {
    if (comment.kind === "file") {
      continue;
    }

    const { line } = sourceFile.getLineAndCharacterOfPosition(comment.pos);
    const lineNumber = line + 1;

    ignoredLines.add(lineNumber);
    ignoredLines.add(lineNumber + 1);
  }

  return ignoredLines;
}

function getIgnoreComments(text: string): Array<{ kind: "file" | "line"; pos: number }> {
  const comments: Array<{ kind: "file" | "line"; pos: number }> = [];
  const commentPattern = /\/\/[^\r\n]*i18n-ignore(?:-file)?\b|\/\*[\s\S]*?i18n-ignore(?:-file)?[\s\S]*?\*\//g;

  for (const match of text.matchAll(commentPattern)) {
    comments.push({
      kind: match[0].includes("i18n-ignore-file") ? "file" : "line",
      pos: match.index,
    });
  }

  return comments;
}

function isIgnoredNode(sourceFile: ts.SourceFile, node: ts.Node, ignoredLines: Set<number>): boolean {
  const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  return ignoredLines.has(startLine);
}

function getScriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }

  if (file.endsWith(".jsx")) {
    return ts.ScriptKind.JSX;
  }

  if (file.endsWith(".js")) {
    return ts.ScriptKind.JS;
  }

  return ts.ScriptKind.TS;
}

function visit(node: ts.Node, callback: (node: ts.Node) => void): void {
  callback(node);
  node.forEachChild((child) => visit(child, callback));
}

function collectStringConstants(sourceFile: ts.SourceFile): Map<string, string> {
  const constants = new Map<string, string>();

  visit(sourceFile, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) {
      return;
    }

    if (!isStringLike(node.initializer)) {
      return;
    }

    constants.set(node.name.text, getStringLikeText(node.initializer));
  });

  return constants;
}

function collectCallExpressionKey(
  node: ts.CallExpression,
  stringConstants: Map<string, string>,
  usedKeys: Set<string>
): void {
  const firstArg = node.arguments[0];

  if (!firstArg) {
    return;
  }

  if (ts.isIdentifier(node.expression) && node.expression.text === "t") {
    const key = getStaticStringValue(firstArg, stringConstants);

    if (key) {
      usedKeys.add(key);
    }

    return;
  }

  if (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "formatMessage" &&
    node.expression.expression.getText() === "intl" &&
    ts.isObjectLiteralExpression(firstArg)
  ) {
    const id = getObjectStringProperty(firstArg, "id", stringConstants);

    if (id) {
      usedKeys.add(id);
    }
  }
}

function getObjectStringProperty(
  objectLiteral: ts.ObjectLiteralExpression,
  propertyName: string,
  stringConstants: Map<string, string>
): string | undefined {
  for (const property of objectLiteral.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }

    const name = property.name;
    const key =
      ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
        ? name.text
        : undefined;

    if (key !== propertyName) {
      continue;
    }

    return getStaticStringValue(property.initializer, stringConstants);
  }

  return undefined;
}

function getStaticStringValue(
  node: ts.Expression,
  stringConstants: Map<string, string>
): string | undefined {
  if (isStringLike(node)) {
    return getStringLikeText(node);
  }

  if (ts.isIdentifier(node)) {
    return stringConstants.get(node.text);
  }

  return undefined;
}

function isStringLike(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function getStringLikeText(node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral): string {
  return node.text;
}

function getJsxStringAttribute(
  attributes: ts.JsxAttributes,
  attributeName: string
): string | undefined {
  for (const property of attributes.properties) {
    if (!ts.isJsxAttribute(property) || property.name.getText() !== attributeName) {
      continue;
    }

    if (property.initializer && ts.isStringLiteral(property.initializer)) {
      return property.initializer.text;
    }
  }

  return undefined;
}

function isVisibleTextAttribute(node: ts.JsxAttribute): boolean {
  const attributeName = node.name.getText();
  const visibleAttributes = new Set(["title", "placeholder", "alt", "label"]);

  return visibleAttributes.has(attributeName);
}

function addHardcodedText(
  file: string,
  sourceFile: ts.SourceFile,
  node: ts.Node,
  rawText: string,
  hardcodedTexts: CheckI18nIssuesOutput["hardcodedTexts"]
): void {
  const content = normalizeHardcodedText(rawText);

  if (!content || !hasHanCharacter(content)) {
    return;
  }

  const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));

  hardcodedTexts.push({
    file,
    text: content,
    line: line + 1,
  });
}

function normalizeHardcodedText(text: string): string | undefined {
  const normalized = text.replace(/\s+/g, " ").trim();

  if (!normalized || /^https?:\/\//.test(normalized) || /^\d+$/.test(normalized)) {
    return undefined;
  }

  return normalized;
}

function hasHanCharacter(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function buildSummary({
  locales,
  missingKeysCount,
  hardcodedTextsCount,
  unusedKeysCount,
}: {
  locales: string[];
  missingKeysCount: number;
  hardcodedTextsCount: number;
  unusedKeysCount: number;
}) {
  return [
    `检测到 ${locales.length} 个语言资源：${locales.join(", ") || "无"}`,
    `发现 ${missingKeysCount} 个缺失 key`,
    `${hardcodedTextsCount} 处硬编码文案`,
    `${unusedKeysCount} 个未使用 key`,
  ].join("；") + "。";
}

function matchesGlob(file: string, pattern: string): boolean {
  const normalizedFile = toPosix(file);
  const normalizedPattern = toPosix(pattern);

  if (normalizedPattern === "**/node_modules/**") {
    return normalizedFile.includes("/node_modules/");
  }

  if (normalizedPattern === "**/dist/**") {
    return normalizedFile.includes("/dist/");
  }

  if (normalizedPattern === "**/*.test.*") {
    return /(^|\/)[^/]+\.test\.[^/]+$/.test(normalizedFile);
  }

  if (normalizedPattern === "**/*.spec.*") {
    return /(^|\/)[^/]+\.spec\.[^/]+$/.test(normalizedFile);
  }

  if (normalizedPattern === "src/**/*.{ts,tsx,js,jsx}") {
    return normalizedFile.startsWith("src/") && /\.(ts|tsx|js|jsx)$/.test(normalizedFile);
  }

  const regex = globToRegExp(normalizedPattern);
  return regex.test(normalizedFile);
}

function globToRegExp(pattern: string): RegExp {
  let source = "";

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    const nextChar = pattern[index + 1];

    if (char === "*" && nextChar === "*") {
      source += ".*";
      index += 1;
      continue;
    }

    if (char === "*") {
      source += "[^/]*";
      continue;
    }

    if (char === "{") {
      const end = pattern.indexOf("}", index);

      if (end !== -1) {
        source += `(${pattern
          .slice(index + 1, end)
          .split(",")
          .map(escapeRegExp)
          .join("|")})`;
        index = end;
        continue;
      }
    }

    source += escapeRegExp(char);
  }

  return new RegExp(`^${source}$`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
