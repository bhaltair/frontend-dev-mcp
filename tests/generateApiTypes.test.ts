import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import { generateApiTypes } from "../src/tools/generateApiTypes.js";

describe("generateApiTypes", () => {
  it("generates TypeScript types and a fetch client from an OpenAPI source", async () => {
    const outputDir = "tests/.tmp/generated-api-basic";
    await fs.rm(outputDir, { recursive: true, force: true });

    const result = await generateApiTypes({
      source: "tests/fixtures/openapi-basic/openapi.json",
      outputDir,
      clientStyle: "fetch",
    });

    expect(result).toEqual({
      source: "tests/fixtures/openapi-basic/openapi.json",
      outputDir,
      files: [
        { path: "tests/.tmp/generated-api-basic/types.ts", kind: "types" },
        { path: "tests/.tmp/generated-api-basic/client.ts", kind: "client" },
      ],
      operationsCount: 3,
      schemaCount: 1,
      summary: "从 tests/fixtures/openapi-basic/openapi.json 生成 1 个 schema、3 个 operation，输出 2 个文件到 tests/.tmp/generated-api-basic。",
    });

    const types = await fs.readFile(path.join(outputDir, "types.ts"), "utf8");
    const client = await fs.readFile(path.join(outputDir, "client.ts"), "utf8");

    expect(types).toContain("export interface User");
    expect(types).toContain("id: string;");
    expect(types).toContain("export interface GetUsersQuery");
    expect(types).toContain("page?: number;");
    expect(types).toContain("export interface GetUserByIdPath");
    expect(types).toContain("export type CreateUserBody = User;");
    expect(client).toContain("export async function getUsers(params: { query?: GetUsersQuery; options?: RequestOptions } = {})");
    expect(client).toContain('request<User[]>("/users"');
    expect(client).toContain("export async function getUserById(params: { path: GetUserByIdPath; options?: RequestOptions })");
    expect(client).toContain('buildPath("/users/{id}", params.path)');
    expect(client).toContain("export async function createUser(params: { body: CreateUserBody; options?: RequestOptions })");
    expect(client).toContain("body: JSON.stringify(params.body)");
  });

  it("uses the default output directory", async () => {
    const outputDir = "src/generated/api";
    await fs.rm(outputDir, { recursive: true, force: true });

    try {
      const result = await generateApiTypes({
        source: "tests/fixtures/openapi-basic/openapi.json",
      });

      expect(result.outputDir).toBe(outputDir);
      await expect(fs.readFile(path.join(outputDir, "types.ts"), "utf8")).resolves.toContain(
        "export interface User"
      );
    } finally {
      await fs.rm(outputDir, { recursive: true, force: true });
    }
  });

  it("filters operations by tag", async () => {
    const outputDir = "tests/.tmp/generated-api-filtered";
    await fs.rm(outputDir, { recursive: true, force: true });

    const result = await generateApiTypes({
      source: "tests/fixtures/openapi-basic/openapi.json",
      outputDir,
      includeTags: ["admin"],
    });

    expect(result.operationsCount).toBe(0);
    await expect(fs.readFile(path.join(outputDir, "client.ts"), "utf8")).resolves.not.toContain(
      "getUsers"
    );
  });

  it("loads OpenAPI YAML specs", async () => {
    const outputDir = "tests/.tmp/generated-api-yaml";
    await fs.rm(outputDir, { recursive: true, force: true });

    const result = await generateApiTypes({
      source: "tests/fixtures/openapi-basic/openapi.yaml",
      outputDir,
      clientStyle: "fetch",
    });

    expect(result.operationsCount).toBe(1);
    expect(result.schemaCount).toBe(1);
    await expect(fs.readFile(path.join(outputDir, "client.ts"), "utf8")).resolves.toContain(
      "export async function getUsers"
    );
  });
});
