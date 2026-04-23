import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod/v3";

export const getProjectStructureSchema = {
  rootDir: z.string().optional().describe("Project root directory. Defaults to the current working directory."),
  includeRoutes: z.boolean().default(true),
  includeModules: z.boolean().default(true),
  includeConfigs: z.boolean().default(true),
  maxDepth: z.number().int().min(1).max(8).default(4),
};

export type GetProjectStructureInput = {
  rootDir?: string;
  includeRoutes?: boolean;
  includeModules?: boolean;
  includeConfigs?: boolean;
  maxDepth?: number;
};

export type GetProjectStructureOutput = {
  rootDir: string;
  framework: "react" | "nextjs" | "vite-react" | "unknown";
  packageManager: "npm" | "pnpm" | "yarn" | "unknown";
  routes?: Array<{
    path: string;
    file: string;
    kind: "page" | "layout" | "api" | "unknown";
  }>;
  modules?: Array<{
    name: string;
    path: string;
    role: "pages" | "components" | "services" | "hooks" | "store" | "i18n" | "unknown";
  }>;
  configFiles?: Array<{
    name: string;
    path: string;
  }>;
  summary: string;
};

type PackageJson = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

export async function getProjectStructure(
  input: GetProjectStructureInput
): Promise<GetProjectStructureOutput> {
  const rootDir = input.rootDir ?? process.cwd();
  const absoluteRootDir = path.resolve(rootDir);
  const maxDepth = input.maxDepth ?? 4;
  const packageJson = await readPackageJson(absoluteRootDir);
  const framework = await detectFramework(absoluteRootDir, packageJson);
  const packageManager = await detectPackageManager(absoluteRootDir);
  const routes = input.includeRoutes === false ? undefined : await scanRoutes(absoluteRootDir, framework, maxDepth);
  const modules = input.includeModules === false ? undefined : await scanModules(absoluteRootDir);
  const configFiles = input.includeConfigs === false ? undefined : await scanConfigFiles(absoluteRootDir);
  const summary = buildSummary({
    framework,
    packageManager,
    routesCount: routes?.length,
    modulesCount: modules?.length,
    configFilesCount: configFiles?.length,
  });

  return {
    rootDir,
    framework,
    packageManager,
    routes,
    modules,
    configFiles,
    summary,
  };
}

async function readPackageJson(rootDir: string): Promise<PackageJson | undefined> {
  const packageJsonPath = path.join(rootDir, "package.json");

  if (!(await exists(packageJsonPath))) {
    return undefined;
  }

  try {
    return JSON.parse(await fs.readFile(packageJsonPath, "utf8")) as PackageJson;
  } catch {
    return undefined;
  }
}

async function detectFramework(
  rootDir: string,
  packageJson: PackageJson | undefined
): Promise<GetProjectStructureOutput["framework"]> {
  const deps = {
    ...(packageJson?.dependencies ?? {}),
    ...(packageJson?.devDependencies ?? {}),
  };

  if ("next" in deps || (await hasAny(rootDir, ["next.config.js", "next.config.mjs", "next.config.ts"]))) {
    return "nextjs";
  }

  if ("vite" in deps || (await hasAny(rootDir, ["vite.config.js", "vite.config.mjs", "vite.config.ts"]))) {
    if ("react" in deps || "@vitejs/plugin-react" in deps) {
      return "vite-react";
    }
  }

  if ("react" in deps) {
    return "react";
  }

  return "unknown";
}

async function detectPackageManager(rootDir: string): Promise<GetProjectStructureOutput["packageManager"]> {
  if (await exists(path.join(rootDir, "pnpm-lock.yaml"))) {
    return "pnpm";
  }

  if (await exists(path.join(rootDir, "yarn.lock"))) {
    return "yarn";
  }

  if (await exists(path.join(rootDir, "package-lock.json"))) {
    return "npm";
  }

  return "unknown";
}

async function scanRoutes(
  rootDir: string,
  framework: GetProjectStructureOutput["framework"],
  maxDepth: number
): Promise<NonNullable<GetProjectStructureOutput["routes"]>> {
  const routes: NonNullable<GetProjectStructureOutput["routes"]> = [];

  if (framework === "nextjs") {
    routes.push(...(await scanNextAppRoutes(rootDir, maxDepth)));
    routes.push(...(await scanNextPagesRoutes(rootDir, maxDepth)));
  } else {
    routes.push(...(await scanPagesDirectoryRoutes(rootDir, maxDepth)));
  }

  return routes.sort((a, b) => a.path.localeCompare(b.path) || a.file.localeCompare(b.file));
}

async function scanNextAppRoutes(
  rootDir: string,
  maxDepth: number
): Promise<NonNullable<GetProjectStructureOutput["routes"]>> {
  const routes: NonNullable<GetProjectStructureOutput["routes"]> = [];

  for (const appDir of ["src/app", "app"]) {
    const absoluteAppDir = path.join(rootDir, appDir);

    if (!(await exists(absoluteAppDir))) {
      continue;
    }

    const files = await walk(absoluteAppDir, maxDepth);

    for (const file of files) {
      const baseName = path.basename(file);

      if (!isRouteFile(baseName, ["page", "layout", "route"])) {
        continue;
      }

      const relativeFile = toPosix(path.relative(rootDir, file));
      const relativeRouteDir = toPosix(path.relative(absoluteAppDir, path.dirname(file)));
      const kind = baseName.startsWith("page.")
        ? "page"
        : baseName.startsWith("layout.")
          ? "layout"
          : baseName.startsWith("route.")
            ? "api"
            : "unknown";

      routes.push({
        path: appRoutePath(relativeRouteDir),
        file: relativeFile,
        kind,
      });
    }
  }

  return routes;
}

async function scanNextPagesRoutes(
  rootDir: string,
  maxDepth: number
): Promise<NonNullable<GetProjectStructureOutput["routes"]>> {
  const routes: NonNullable<GetProjectStructureOutput["routes"]> = [];

  for (const pagesDir of ["src/pages", "pages"]) {
    const absolutePagesDir = path.join(rootDir, pagesDir);

    if (!(await exists(absolutePagesDir))) {
      continue;
    }

    const files = await walk(absolutePagesDir, maxDepth);

    for (const file of files) {
      const baseName = path.basename(file);

      if (!/\.(tsx|ts|jsx|js)$/.test(baseName) || baseName.startsWith("_")) {
        continue;
      }

      const relativeFile = toPosix(path.relative(rootDir, file));
      const relativeWithoutExt = stripExtension(toPosix(path.relative(absolutePagesDir, file)));
      const isApi = relativeWithoutExt.startsWith("api/");

      routes.push({
        path: pageRoutePath(relativeWithoutExt),
        file: relativeFile,
        kind: isApi ? "api" : "page",
      });
    }
  }

  return routes;
}

async function scanPagesDirectoryRoutes(
  rootDir: string,
  maxDepth: number
): Promise<NonNullable<GetProjectStructureOutput["routes"]>> {
  const routes: NonNullable<GetProjectStructureOutput["routes"]> = [];
  const pagesDir = path.join(rootDir, "src/pages");

  if (!(await exists(pagesDir))) {
    return routes;
  }

  const files = await walk(pagesDir, maxDepth);

  for (const file of files) {
    if (!/\.(tsx|ts|jsx|js)$/.test(file)) {
      continue;
    }

    const relativeFile = toPosix(path.relative(rootDir, file));
    const relativeWithoutExt = stripExtension(toPosix(path.relative(pagesDir, file)));

    routes.push({
      path: pageRoutePath(relativeWithoutExt),
      file: relativeFile,
      kind: "page",
    });
  }

  return routes;
}

async function scanModules(rootDir: string): Promise<NonNullable<GetProjectStructureOutput["modules"]>> {
  const candidates: Array<{ path: string; role: NonNullable<GetProjectStructureOutput["modules"]>[number]["role"] }> = [
    { path: "src/app", role: "pages" },
    { path: "app", role: "pages" },
    { path: "src/pages", role: "pages" },
    { path: "pages", role: "pages" },
    { path: "src/components", role: "components" },
    { path: "components", role: "components" },
    { path: "src/services", role: "services" },
    { path: "services", role: "services" },
    { path: "src/hooks", role: "hooks" },
    { path: "hooks", role: "hooks" },
    { path: "src/store", role: "store" },
    { path: "store", role: "store" },
    { path: "src/locales", role: "i18n" },
    { path: "src/i18n", role: "i18n" },
    { path: "locales", role: "i18n" },
    { path: "i18n", role: "i18n" },
  ];
  const modules: NonNullable<GetProjectStructureOutput["modules"]> = [];

  for (const candidate of candidates) {
    if (await exists(path.join(rootDir, candidate.path))) {
      modules.push({
        name: path.basename(candidate.path),
        path: candidate.path,
        role: candidate.role,
      });
    }
  }

  return modules.sort((a, b) => a.path.localeCompare(b.path));
}

async function scanConfigFiles(rootDir: string): Promise<NonNullable<GetProjectStructureOutput["configFiles"]>> {
  const configNames = [
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
    "vite.config.js",
    "vite.config.mjs",
    "next.config.js",
    "next.config.mjs",
    "next.config.ts",
    "eslint.config.js",
    ".eslintrc.json",
    "prettier.config.js",
    ".prettierrc",
    "tailwind.config.ts",
    "tailwind.config.js",
  ];
  const configFiles: NonNullable<GetProjectStructureOutput["configFiles"]> = [];

  for (const name of configNames) {
    if (await exists(path.join(rootDir, name))) {
      configFiles.push({ name, path: name });
    }
  }

  return configFiles;
}

async function walk(dir: string, maxDepth: number, currentDepth = 0): Promise<string[]> {
  if (currentDepth > maxDepth || !(await exists(dir))) {
    return [];
  }

  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (["node_modules", "dist", ".next", ".git"].includes(entry.name)) {
        continue;
      }

      files.push(...(await walk(fullPath, maxDepth, currentDepth + 1)));
      continue;
    }

    if (entry.isFile()) {
      files.push(fullPath);
    }
  }

  return files;
}

function buildSummary({
  framework,
  packageManager,
  routesCount,
  modulesCount,
  configFilesCount,
}: {
  framework: GetProjectStructureOutput["framework"];
  packageManager: GetProjectStructureOutput["packageManager"];
  routesCount?: number;
  modulesCount?: number;
  configFilesCount?: number;
}): string {
  const frameworkLabel = {
    react: "React",
    nextjs: "Next.js",
    "vite-react": "Vite React",
    unknown: "unknown",
  }[framework];
  const parts = [`项目使用 ${frameworkLabel}`];

  if (packageManager !== "unknown") {
    parts.push(`包管理器为 ${packageManager}`);
  }

  if (routesCount !== undefined) {
    parts.push(`检测到 ${routesCount} 个路由`);
  }

  if (modulesCount !== undefined) {
    parts.push(`检测到 ${modulesCount} 个模块目录`);
  }

  if (configFilesCount !== undefined) {
    parts.push(`检测到 ${configFilesCount} 个关键配置文件`);
  }

  return `${parts.join("；")}。`;
}

function isRouteFile(fileName: string, names: string[]): boolean {
  return names.some((name) => new RegExp(`^${name}\\.(tsx|ts|jsx|js)$`).test(fileName));
}

function appRoutePath(relativeRouteDir: string): string {
  if (!relativeRouteDir || relativeRouteDir === ".") {
    return "/";
  }

  return `/${relativeRouteDir}`;
}

function pageRoutePath(relativeWithoutExt: string): string {
  const normalized = relativeWithoutExt.replace(/\/index$/, "");

  if (!normalized || normalized === "index") {
    return "/";
  }

  return `/${normalized
    .split("/")
    .map((segment) => lowerFirst(segment))
    .join("/")}`;
}

function stripExtension(filePath: string): string {
  return filePath.replace(/\.(tsx|ts|jsx|js)$/, "");
}

async function hasAny(rootDir: string, relativePaths: string[]): Promise<boolean> {
  for (const relativePath of relativePaths) {
    if (await exists(path.join(rootDir, relativePath))) {
      return true;
    }
  }

  return false;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function lowerFirst(value: string): string {
  return value ? `${value[0].toLowerCase()}${value.slice(1)}` : value;
}
