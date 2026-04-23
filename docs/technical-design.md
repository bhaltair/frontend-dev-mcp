# frontend-dev-mcp 技术设计文档

## 1. 项目背景与目标

`frontend-dev-mcp` 是一个面向前端研发场景的 MCP Server 项目，目标是把常见的前端工程理解、接口联动和国际化治理能力封装为标准化 AI Tools，帮助 AI 助手更快理解项目上下文，并辅助开发者减少重复性工程工作。

第一版聚焦 3 个工具：

- `get_project_structure`：生成前端项目地图，识别框架、包管理器、路由、模块分层和关键配置文件。
- `generate_api_types`：根据 OpenAPI 文档生成 TypeScript 类型和基础 API client，后续可扩展 React Query hooks。
- `check_i18n_issues`：扫描多语言资源和源码，发现缺失 key、未使用 key 和硬编码文案。

设计目标：

- 工具名清晰，体现动作和用途。
- 输入参数结构化，便于模型调用和后续扩展。
- 输出同时提供 `content` 与 `structuredContent`。
- MVP 优先可运行、可验证、可写进简历，避免第一版做成复杂 codegen 平台。

## 2. 整体架构

项目采用 TypeScript、MCP TypeScript SDK、`zod/v3` 和 stdio transport。整体分为 4 层：

- MCP 入口层：创建 `McpServer`，注册 tools，连接 stdio transport。
- Tool 适配层：定义 zod schema，接收 MCP 输入，调用内部服务，组装 MCP 结果。
- Service 业务层：实现项目扫描、OpenAPI 加载与生成、i18n 检查等核心逻辑。
- Utils 基础层：封装文件系统、路径、glob、文本处理等通用能力。

推荐调用流程：

```txt
MCP Client
  -> stdio transport
  -> src/index.ts
  -> src/tools/*.ts
  -> src/services/*.ts
  -> src/utils/*.ts
  -> MCP tool result
```

所有 tool 的返回格式统一为：

```ts
return {
  content: [
    {
      type: "text",
      text: result.summary,
    },
  ],
  structuredContent: result,
};
```

## 3. 目录结构设计

建议目录如下：

```txt
frontend-dev-mcp/
  docs/
    technical-design.md
  src/
    index.ts
    tools/
      getProjectStructure.ts
      generateApiTypes.ts
      checkI18nIssues.ts
    services/
      routeScanner.ts
      moduleScanner.ts
      openapiLoader.ts
      typeGenerator.ts
      i18nScanner.ts
    utils/
      fs.ts
      path.ts
      glob.ts
      text.ts
  package.json
  tsconfig.json
```

第一轮实现不需要一次性写满所有服务文件，可以按 MVP 顺序逐步补齐：

1. `check_i18n_issues`
2. `generate_api_types`
3. `get_project_structure`

## 4. Tool 1：get_project_structure

### 4.1 用途

`get_project_structure` 用于让 AI 快速建立前端项目地图，包括：

- 项目框架类型。
- 包管理器。
- 路由入口与页面文件。
- 常见模块目录，例如 components、services、hooks、store、i18n。
- 关键配置文件。

该工具第一版不做完整 AST 分析，优先通过文件系统结构和关键配置文件进行可靠推断。

### 4.2 Input Schema

```ts
type GetProjectStructureInput = {
  rootDir?: string;
  includeRoutes?: boolean;
  includeModules?: boolean;
  includeConfigs?: boolean;
  maxDepth?: number;
};
```

zod schema 建议：

```ts
import { z } from "zod/v3";

export const getProjectStructureSchema = {
  rootDir: z.string().optional().describe("项目根目录，默认当前工作目录"),
  includeRoutes: z.boolean().default(true),
  includeModules: z.boolean().default(true),
  includeConfigs: z.boolean().default(true),
  maxDepth: z.number().int().min(1).max(8).default(4),
};
```

### 4.3 Output Schema

```ts
type GetProjectStructureOutput = {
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
    role:
      | "pages"
      | "components"
      | "services"
      | "hooks"
      | "store"
      | "i18n"
      | "unknown";
  }>;
  configFiles?: Array<{
    name: string;
    path: string;
  }>;
  summary: string;
};
```

### 4.4 实现流程

1. 解析 `rootDir`，默认使用当前工作目录。
2. 读取 `package.json`，根据 dependencies/devDependencies 判断 React、Next.js、Vite。
3. 根据 lockfile 判断包管理器：
   - `pnpm-lock.yaml` -> `pnpm`
   - `yarn.lock` -> `yarn`
   - `package-lock.json` -> `npm`
4. 检查关键目录和配置文件：
   - `next.config.*`
   - `vite.config.*`
   - `src/app`
   - `src/pages`
   - `app`
   - `pages`
   - `src/router`
   - `src/routes`
5. 根据 `includeRoutes` 扫描路由：
   - Next.js App Router：`app/**/page.tsx`、`src/app/**/page.tsx`
   - Next.js Pages Router：`pages/**/*.tsx`、`src/pages/**/*.tsx`
   - React Router：优先识别 `src/router/**`、`src/routes/**`
6. 根据 `includeModules` 扫描高价值模块目录。
7. 根据 `includeConfigs` 返回关键配置文件。
8. 汇总生成自然语言 `summary`。

### 4.5 边界策略

- 找不到 `package.json` 时，`framework` 和 `packageManager` 返回 `unknown`。
- 空目录不报错，返回空 routes/modules/configFiles，并在 summary 中说明未发现前端项目特征。
- `maxDepth` 限制目录遍历深度，避免扫描大型仓库时耗时过长。
- 路由推断只作为项目地图参考，不承诺覆盖所有动态运行时路由。

## 5. Tool 2：generate_api_types

### 5.1 用途

`generate_api_types` 根据 OpenAPI 文档生成前端可使用的 API 类型和请求函数。第一版优先支持：

- 读取本地 OpenAPI JSON/YAML。
- 可选读取 URL source。
- 按 tag 过滤 operations。
- 生成 TypeScript types。
- 生成 fetch 或 axios 风格的 client。

React Query hooks 作为可选能力，通过 `generateHooks` 控制。

### 5.2 Input Schema

```ts
type GenerateApiTypesInput = {
  source: string;
  outputDir?: string;
  clientStyle?: "fetch" | "axios";
  generateHooks?: boolean;
  includeTags?: string[];
  excludeTags?: string[];
};
```

zod schema 建议：

```ts
import { z } from "zod/v3";

export const generateApiTypesSchema = {
  source: z.string().describe("OpenAPI json/yaml 文件路径或 URL"),
  outputDir: z.string().default("src/generated/api"),
  clientStyle: z.enum(["fetch", "axios"]).default("fetch"),
  generateHooks: z.boolean().default(false),
  includeTags: z.array(z.string()).optional(),
  excludeTags: z.array(z.string()).optional(),
};
```

### 5.3 Output Schema

```ts
type GenerateApiTypesOutput = {
  source: string;
  outputDir: string;
  files: Array<{
    path: string;
    kind: "types" | "client" | "hooks";
  }>;
  operationsCount: number;
  schemaCount: number;
  summary: string;
};
```

### 5.4 实现流程

1. `openapiLoader` 根据 `source` 判断来源：
   - 本地 `.json`
   - 本地 `.yaml` / `.yml`
   - HTTP/HTTPS URL
2. 将 OpenAPI 文档规范化为统一对象。
3. 读取 `components.schemas`，生成 `types.ts`。
4. 读取 `paths` 下的 operations，结合 `includeTags` 和 `excludeTags` 过滤。
5. 根据 `clientStyle` 生成 `client.ts`：
   - `fetch`：生成基于统一 `request<T>()` 的函数。
   - `axios`：生成基于 axios instance 的函数。
6. 当 `generateHooks = true` 时，生成 `hooks.ts`，封装 React Query hooks。
7. 返回生成文件列表、schema 数量、operation 数量和 summary。

### 5.5 输出文件建议

默认输出目录为 `src/generated/api`：

```txt
src/generated/api/
  types.ts
  client.ts
  hooks.ts
```

`hooks.ts` 仅在 `generateHooks = true` 时生成。

### 5.6 边界策略

- `source` 不存在或无法访问时返回明确错误信息。
- OpenAPI 格式无效时返回解析错误，不生成半成品文件。
- `includeTags` 和 `excludeTags` 同时存在时，先 include 再 exclude。
- 如果 spec 中没有 operations，允许只生成 types，并在 summary 中说明。
- 第一版不追求覆盖所有 OpenAPI 复杂特性，例如 oneOf、anyOf、allOf 的高级组合可以先采用保守类型生成策略。

## 6. Tool 3：check_i18n_issues

### 6.1 用途

`check_i18n_issues` 用于扫描前端项目中的国际化问题，第一版覆盖：

- 缺失 key。
- 未使用 key。
- 硬编码文案。

该工具更偏工程治理，适合作为项目 MVP 的第一优先级。

### 6.2 Input Schema

```ts
type CheckI18nIssuesInput = {
  rootDir?: string;
  localeDir?: string;
  defaultLocale?: string;
  checkHardcodedText?: boolean;
  checkMissingKeys?: boolean;
  checkUnusedKeys?: boolean;
  include?: string[];
  exclude?: string[];
};
```

zod schema 建议：

```ts
import { z } from "zod/v3";

export const checkI18nIssuesSchema = {
  rootDir: z.string().optional(),
  localeDir: z.string().default("src/locales"),
  defaultLocale: z.string().default("en"),
  checkHardcodedText: z.boolean().default(true),
  checkMissingKeys: z.boolean().default(true),
  checkUnusedKeys: z.boolean().default(true),
  include: z.array(z.string()).default(["src/**/*.{ts,tsx,js,jsx}"]),
  exclude: z.array(z.string()).default([
    "**/*.test.*",
    "**/*.spec.*",
    "**/node_modules/**",
    "**/dist/**",
  ]),
};
```

### 6.3 Output Schema

```ts
type CheckI18nIssuesOutput = {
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
```

### 6.4 实现流程

1. 解析 `rootDir`，默认当前工作目录。
2. 定位 `localeDir`，读取 locale JSON 文件：
   - `src/locales/en.json`
   - `src/locales/zh-CN.json`
   - 其他同级 locale 文件
3. 将嵌套 locale 对象 flatten，例如：

```json
{
  "user": {
    "title": "User"
  }
}
```

转换为：

```ts
{
  "user.title": "User"
}
```

4. 扫描源码中 key 使用，第一版识别：
   - `t("user.title")`
   - `t('user.title')`
   - `intl.formatMessage({ id: "user.title" })`
5. 当 `checkMissingKeys = true` 时，以 `defaultLocale` 为基准比对其他 locale。
6. 当 `checkUnusedKeys = true` 时，将 locale keys 与源码使用 keys 做差集。
7. 当 `checkHardcodedText = true` 时，扫描 TSX/JSX 中的中文硬编码文案。
8. 汇总问题数量和关键发现，生成 summary。

### 6.5 误报控制

默认排除：

- 测试文件：`**/*.test.*`、`**/*.spec.*`
- 构建产物：`**/dist/**`
- 依赖目录：`**/node_modules/**`

硬编码文案扫描第一版采用保守策略：

- 优先识别 JSX 文本节点中的中文。
- 忽略 URL、纯数字、className、data-testid 等明显非展示文案。
- 注释中的中文不计入硬编码文案。
- `aria-*` 是否计入可以作为后续配置项扩展，第一版默认不强制。

## 7. MCP 工具注册与统一返回格式

`src/index.ts` 负责创建 MCP Server、注册 tools 并连接 stdio transport。

示意代码：

```ts
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { getProjectStructureSchema, getProjectStructure } from "./tools/getProjectStructure";
import { generateApiTypesSchema, generateApiTypes } from "./tools/generateApiTypes";
import { checkI18nIssuesSchema, checkI18nIssues } from "./tools/checkI18nIssues";

const server = new McpServer({
  name: "frontend-dev-mcp",
  version: "0.1.0",
});

server.tool(
  "get_project_structure",
  "Analyze the frontend project structure, routes, modules, and key config files.",
  getProjectStructureSchema,
  async (input) => {
    const result = await getProjectStructure(input);

    return {
      content: [{ type: "text", text: result.summary }],
      structuredContent: result,
    };
  }
);

server.tool(
  "generate_api_types",
  "Generate TypeScript API types and client code from an OpenAPI spec.",
  generateApiTypesSchema,
  async (input) => {
    const result = await generateApiTypes(input);

    return {
      content: [{ type: "text", text: result.summary }],
      structuredContent: result,
    };
  }
);

server.tool(
  "check_i18n_issues",
  "Scan locale resources and source files for missing keys, unused keys, and hardcoded text.",
  checkI18nIssuesSchema,
  async (input) => {
    const result = await checkI18nIssues(input);

    return {
      content: [{ type: "text", text: result.summary }],
      structuredContent: result,
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
```

## 8. 错误处理与边界策略

通用原则：

- 参数校验交给 zod schema。
- 文件不存在、权限不足、格式无效等错误需要返回可读信息。
- 对用户输入路径做规范化处理，避免路径拼接错误。
- 对大型仓库扫描设置深度、include/exclude 和数量限制。
- 工具执行失败时，不返回误导性的 `structuredContent` 成功结果。

建议错误分类：

- `InvalidInputError`：输入参数不符合业务要求，例如 `source` 为空。
- `FileReadError`：文件不存在、无权限或无法读取。
- `ParseError`：JSON、YAML、OpenAPI 或 locale 文件解析失败。
- `GenerationError`：API 代码生成失败。
- `ScanError`：项目扫描或 i18n 扫描过程失败。

对于 MCP tool handler，可以将错误转换成文本内容：

```ts
return {
  content: [
    {
      type: "text",
      text: `执行失败：${error.message}`,
    },
  ],
  isError: true,
};
```

## 9. 测试计划

### 9.1 get_project_structure

需要覆盖：

- Next.js App Router 项目。
- Next.js Pages Router 项目。
- Vite React 项目。
- 普通 React 项目。
- 空目录。
- 没有 `package.json` 的目录。
- `npm`、`pnpm`、`yarn` lockfile 识别。
- `includeRoutes`、`includeModules`、`includeConfigs` 开关生效。
- `maxDepth` 限制生效。

### 9.2 generate_api_types

需要覆盖：

- 本地 OpenAPI JSON。
- 本地 OpenAPI YAML。
- URL source。
- `includeTags` 过滤。
- `excludeTags` 过滤。
- 同时配置 include/exclude 时先 include 再 exclude。
- `clientStyle = "fetch"`。
- `clientStyle = "axios"`。
- `generateHooks = true` 时生成 hooks。
- spec 中没有 operations 时仍能生成 types 或给出清晰 summary。
- OpenAPI 格式错误时返回明确错误。

### 9.3 check_i18n_issues

需要覆盖：

- locale JSON 嵌套对象 flatten。
- 默认 locale 存在，其他 locale 缺失 key。
- locale 中存在未使用 key。
- 源码中存在 `t("key")`。
- 源码中存在 `intl.formatMessage({ id: "key" })`。
- TSX 中存在中文硬编码文本。
- `include` 和 `exclude` 生效。
- 测试文件、构建产物、依赖目录不参与扫描。
- localeDir 不存在时返回清晰错误。

### 9.4 测试组织方式

建议使用 fixture 项目做集成测试，而不是只测试纯函数：

```txt
tests/
  fixtures/
    vite-react-basic/
    next-app-router/
    i18n-missing-keys/
    openapi-basic/
  getProjectStructure.test.ts
  generateApiTypes.test.ts
  checkI18nIssues.test.ts
```

集成测试重点验证 tool 输入到 structured output 的完整链路。

## 10. 里程碑与优先级

### P1：check_i18n_issues

优先实现原因：

- 最容易做出可见效果。
- 前端工程治理属性强。
- 测试 fixture 容易构造。
- 简历表达清晰。

交付标准：

- 支持 JSON locale。
- 支持 missing keys、unused keys、hardcoded text。
- 支持 include/exclude。
- 返回结构化结果和 summary。

### P2：generate_api_types

优先实现原因：

- 能体现接口契约联动和研发提效。
- 与业务页面开发关系直接。
- 后续可逐步扩展 hooks、mock、schema 校验等能力。

交付标准：

- 支持 OpenAPI JSON/YAML。
- 支持 tag 过滤。
- 支持生成 `types.ts` 和 `client.ts`。
- 可选生成 `hooks.ts`。

### P3：get_project_structure

优先实现原因：

- 适合作为 AI 上下文底座。
- 能帮助后续工具选择更合理的默认路径。
- 实现范围较散，适合在前两个工具稳定后补强。

交付标准：

- 能识别 Next.js、Vite React、普通 React、unknown。
- 能识别包管理器。
- 能返回 routes、modules、configFiles。
- 能生成简洁准确的项目 summary。

## 11. 简历表述建议

可用于简历的项目描述：

> frontend-dev-mcp：基于 MCP 协议实现前端研发辅助工具，提供项目结构解析、OpenAPI 类型与请求代码生成、i18n 缺失与硬编码扫描等能力，将前端工程中的代码理解、接口联动与规范治理抽象为标准化 AI Tools，提升业务页面开发与仓库维护效率。

可拆分为经历 bullet：

- 设计并实现 MCP Server，将前端项目结构解析、API 类型生成和 i18n 检查封装为标准化 AI Tools。
- 基于 OpenAPI 文档生成 TypeScript 类型与请求函数，降低接口对接中的重复样板代码和类型不一致风险。
- 构建 i18n 扫描能力，支持缺失 key、未使用 key 与硬编码文案检查，提升多语言项目治理效率。
- 通过结构化输入输出 schema 和统一 `structuredContent` 返回格式，增强 AI 工具调用的稳定性和可解释性。
