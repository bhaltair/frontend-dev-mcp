import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { promises as fs } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

const clients: Client[] = [];

describe("MCP server integration", () => {
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  it("lists the registered frontend tools over stdio", async () => {
    const client = await connectClient();

    const result = await client.listTools();

    expect(result.tools.map((tool) => tool.name).sort()).toEqual([
      "check_i18n_issues",
      "generate_api_types",
      "get_project_structure",
    ]);
  });

  it("calls check_i18n_issues over stdio and returns structured content", async () => {
    const client = await connectClient();

    const result = await client.callTool({
      name: "check_i18n_issues",
      arguments: {
        rootDir: "tests/fixtures/i18n-missing-keys",
        localeDir: "src/locales",
        defaultLocale: "en",
      },
    });

    expect(result.content).toEqual([
      {
        type: "text",
        text: expect.stringContaining("发现 5 个缺失 key"),
      },
    ]);
    expect(result.structuredContent).toMatchObject({
      localeDir: "src/locales",
      locales: ["en", "zh-CN"],
      missingKeys: [
        { locale: "zh-CN", key: "common.cancel", basedOn: "en" },
        { locale: "zh-CN", key: "ignored.file", basedOn: "en" },
        { locale: "zh-CN", key: "ignored.title", basedOn: "en" },
        { locale: "zh-CN", key: "profile.title", basedOn: "en" },
        { locale: "zh-CN", key: "settings.title", basedOn: "en" },
      ],
      hardcodedTexts: [
        { file: "src/App.tsx", text: "编辑", line: 17 },
        { file: "src/App.tsx", text: "保存", line: 17 },
        { file: "src/App.tsx", text: "删除", line: 18 },
      ],
      unusedKeys: [
        { locale: "en", key: "common.cancel" },
        { locale: "en", key: "ignored.file" },
        { locale: "en", key: "ignored.title" },
      ],
    });
  });

  it("calls generate_api_types over stdio and writes generated files", async () => {
    const outputDir = "tests/.tmp/mcp-generated-api";
    await fs.rm(outputDir, { recursive: true, force: true });
    const client = await connectClient();

    const result = await client.callTool({
      name: "generate_api_types",
      arguments: {
        source: "tests/fixtures/openapi-basic/openapi.json",
        outputDir,
        clientStyle: "fetch",
        includeTags: ["user"],
      },
    });

    expect(result.content).toEqual([
      {
        type: "text",
        text: "从 tests/fixtures/openapi-basic/openapi.json 生成 1 个 schema、3 个 operation，输出 2 个文件到 tests/.tmp/mcp-generated-api。",
      },
    ]);
    expect(result.structuredContent).toMatchObject({
      source: "tests/fixtures/openapi-basic/openapi.json",
      outputDir,
      operationsCount: 3,
      schemaCount: 1,
      files: [
        { path: "tests/.tmp/mcp-generated-api/types.ts", kind: "types" },
        { path: "tests/.tmp/mcp-generated-api/client.ts", kind: "client" },
      ],
    });
    await expect(fs.readFile(`${outputDir}/client.ts`, "utf8")).resolves.toContain(
      "export async function getUsers"
    );
  });

  it("calls get_project_structure over stdio and returns project map", async () => {
    const client = await connectClient();

    const result = await client.callTool({
      name: "get_project_structure",
      arguments: {
        rootDir: "tests/fixtures/vite-react-basic",
      },
    });

    expect(result.content).toEqual([
      {
        type: "text",
        text: expect.stringContaining("项目使用 Vite React"),
      },
    ]);
    expect(result.structuredContent).toMatchObject({
      rootDir: "tests/fixtures/vite-react-basic",
      framework: "vite-react",
      packageManager: "pnpm",
      routes: [{ path: "/home", file: "src/pages/Home.tsx", kind: "page" }],
      modules: [
        { name: "components", path: "src/components", role: "components" },
        { name: "hooks", path: "src/hooks", role: "hooks" },
        { name: "locales", path: "src/locales", role: "i18n" },
        { name: "pages", path: "src/pages", role: "pages" },
        { name: "services", path: "src/services", role: "services" },
      ],
    });
  });
});

async function connectClient() {
  const transport = new StdioClientTransport({
    command: "node",
    args: ["dist/index.js"],
    cwd: process.cwd(),
    stderr: "pipe",
  });
  const client = new Client({
    name: "frontend-dev-mcp-integration-test",
    version: "0.1.0",
  });

  clients.push(client);
  await client.connect(transport);

  return client;
}
