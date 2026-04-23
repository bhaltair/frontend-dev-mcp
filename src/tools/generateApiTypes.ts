import { promises as fs } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod/v3";

export const generateApiTypesSchema = {
  source: z.string().describe("OpenAPI JSON/YAML file path or URL."),
  outputDir: z.string().default("src/generated/api"),
  clientStyle: z.enum(["fetch", "axios"]).default("fetch"),
  generateHooks: z.boolean().default(false),
  includeTags: z.array(z.string()).optional(),
  excludeTags: z.array(z.string()).optional(),
};

export type GenerateApiTypesInput = {
  source: string;
  outputDir?: string;
  clientStyle?: "fetch" | "axios";
  generateHooks?: boolean;
  includeTags?: string[];
  excludeTags?: string[];
};

export type GenerateApiTypesOutput = {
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

type OpenApiSpec = {
  openapi?: string;
  paths?: Record<string, PathItem>;
  components?: {
    schemas?: Record<string, JsonSchema>;
  };
};

type PathItem = Partial<Record<HttpMethod, Operation>> & {
  parameters?: ParameterObject[];
};

type Operation = {
  operationId?: string;
  tags?: string[];
  parameters?: ParameterObject[];
  requestBody?: RequestBodyObject;
  responses?: Record<string, ResponseObject>;
};

type ParameterObject = {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  schema?: JsonSchema;
};

type RequestBodyObject = {
  required?: boolean;
  content?: Record<string, { schema?: JsonSchema }>;
};

type ResponseObject = {
  content?: Record<string, { schema?: JsonSchema }>;
};

type JsonSchema = {
  $ref?: string;
  type?: string;
  format?: string;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: Array<string | number | boolean | null>;
  additionalProperties?: boolean | JsonSchema;
};

type GeneratedOperation = {
  functionName: string;
  method: HttpMethod;
  route: string;
  responseType: string;
  pathParams: OperationParameter[];
  queryParams: OperationParameter[];
  requestBodyType?: string;
  pathTypeName?: string;
  queryTypeName?: string;
  bodyTypeName?: string;
};

type OperationParameter = {
  name: string;
  required: boolean;
  type: string;
};

type HttpMethod = "get" | "post" | "put" | "patch" | "delete" | "head" | "options";

const HTTP_METHODS: HttpMethod[] = ["get", "post", "put", "patch", "delete", "head", "options"];

export async function generateApiTypes(
  input: GenerateApiTypesInput
): Promise<GenerateApiTypesOutput> {
  const outputDir = input.outputDir ?? "src/generated/api";
  const absoluteOutputDir = path.resolve(outputDir);
  const clientStyle = input.clientStyle ?? "fetch";
  const spec = await loadOpenApiSpec(input.source);
  const schemas = spec.components?.schemas ?? {};
  const operations = collectOperations(spec, input.includeTags, input.excludeTags);
  const files: GenerateApiTypesOutput["files"] = [];

  await fs.mkdir(absoluteOutputDir, { recursive: true });

  await writeGeneratedFile(
    outputDir,
    absoluteOutputDir,
    "types.ts",
    "types",
    generateTypesFile(schemas, operations),
    files
  );
  await writeGeneratedFile(
    outputDir,
    absoluteOutputDir,
    "client.ts",
    "client",
    generateClientFile(operations, clientStyle),
    files
  );

  if (input.generateHooks) {
    await writeGeneratedFile(
      outputDir,
      absoluteOutputDir,
      "hooks.ts",
      "hooks",
      generateHooksFile(operations),
      files
    );
  }

  const summary = `从 ${input.source} 生成 ${Object.keys(schemas).length} 个 schema、${operations.length} 个 operation，输出 ${files.length} 个文件到 ${outputDir}。`;

  return {
    source: input.source,
    outputDir,
    files,
    operationsCount: operations.length,
    schemaCount: Object.keys(schemas).length,
    summary,
  };
}

async function loadOpenApiSpec(source: string): Promise<OpenApiSpec> {
  const text = await loadSourceText(source);

  try {
    const parsed = source.endsWith(".yaml") || source.endsWith(".yml") ? parseYaml(text) : JSON.parse(text);

    if (!isRecord(parsed)) {
      throw new Error("Spec root must be an object.");
    }

    return parsed as OpenApiSpec;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse OpenAPI spec ${source}: ${message}`);
  }
}

async function loadSourceText(source: string): Promise<string> {
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source);

    if (!response.ok) {
      throw new Error(`Failed to fetch OpenAPI spec ${source}: ${response.status} ${response.statusText}`);
    }

    return response.text();
  }

  return fs.readFile(path.resolve(source), "utf8");
}

function collectOperations(
  spec: OpenApiSpec,
  includeTags?: string[],
  excludeTags?: string[]
): GeneratedOperation[] {
  const operations: GeneratedOperation[] = [];

  for (const [route, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];

      if (!operation || !shouldIncludeOperation(operation, includeTags, excludeTags)) {
        continue;
      }

      const functionName = toOperationFunctionName(operation.operationId, method, route);
      const parameters = [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])];
      const pathParams = parametersToOperationParameters(parameters, "path");
      const queryParams = parametersToOperationParameters(parameters, "query");
      const requestBodyType = getRequestBodyType(operation);

      operations.push({
        functionName,
        method,
        route,
        responseType: getOperationResponseType(operation),
        pathParams,
        queryParams,
        requestBodyType,
        pathTypeName: pathParams.length > 0 ? `${capitalize(functionName)}Path` : undefined,
        queryTypeName: queryParams.length > 0 ? `${capitalize(functionName)}Query` : undefined,
        bodyTypeName: requestBodyType ? `${capitalize(functionName)}Body` : undefined,
      });
    }
  }

  return operations.sort((a, b) => a.functionName.localeCompare(b.functionName));
}

function shouldIncludeOperation(
  operation: Operation,
  includeTags?: string[],
  excludeTags?: string[]
): boolean {
  const tags = operation.tags ?? [];

  if (includeTags && includeTags.length > 0 && !tags.some((tag) => includeTags.includes(tag))) {
    return false;
  }

  if (excludeTags && excludeTags.length > 0 && tags.some((tag) => excludeTags.includes(tag))) {
    return false;
  }

  return true;
}

function parametersToOperationParameters(
  parameters: ParameterObject[],
  location: "path" | "query"
): OperationParameter[] {
  return parameters
    .filter((parameter) => parameter.in === location)
    .map((parameter) => ({
      name: parameter.name,
      required: location === "path" ? true : parameter.required === true,
      type: schemaToType(parameter.schema),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function generateTypesFile(schemas: Record<string, JsonSchema>, operations: GeneratedOperation[]): string {
  const parts = [
    "/* eslint-disable */",
    "// This file was generated by frontend-dev-mcp. Do not edit manually.",
    "",
  ];

  for (const [schemaName, schema] of Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b))) {
    parts.push(generateTypeDeclaration(schemaName, schema), "");
  }

  if (Object.keys(schemas).length === 0) {
    parts.push("export type EmptySchema = Record<string, never>;", "");
  }

  for (const operation of operations) {
    parts.push(...generateOperationTypeDeclarations(operation));
  }

  return `${parts.join("\n").trimEnd()}\n`;
}

function generateOperationTypeDeclarations(operation: GeneratedOperation): string[] {
  const parts: string[] = [];

  if (operation.pathTypeName) {
    parts.push(generateParameterInterface(operation.pathTypeName, operation.pathParams), "");
  }

  if (operation.queryTypeName) {
    parts.push(generateParameterInterface(operation.queryTypeName, operation.queryParams), "");
  }

  if (operation.bodyTypeName && operation.requestBodyType) {
    parts.push(`export type ${operation.bodyTypeName} = ${operation.requestBodyType};`, "");
  }

  return parts;
}

function generateParameterInterface(name: string, parameters: OperationParameter[]): string {
  const lines = [`export interface ${name} {`];

  for (const parameter of parameters) {
    const optional = parameter.required ? "" : "?";
    lines.push(`  ${toPropertyName(parameter.name)}${optional}: ${parameter.type};`);
  }

  lines.push("}");
  return lines.join("\n");
}

function generateTypeDeclaration(name: string, schema: JsonSchema): string {
  if (schema.type === "object" || schema.properties) {
    const required = new Set(schema.required ?? []);
    const lines = [`export interface ${toTypeName(name)} {`];

    for (const [propertyName, propertySchema] of Object.entries(schema.properties ?? {}).sort(([a], [b]) =>
      a.localeCompare(b)
    )) {
      const optional = required.has(propertyName) ? "" : "?";
      lines.push(`  ${toPropertyName(propertyName)}${optional}: ${schemaToType(propertySchema)};`);
    }

    if ((schema.properties ?? {}) && Object.keys(schema.properties ?? {}).length === 0) {
      lines.push("  [key: string]: unknown;");
    }

    lines.push("}");
    return lines.join("\n");
  }

  return `export type ${toTypeName(name)} = ${schemaToType(schema)};`;
}

function generateClientFile(operations: GeneratedOperation[], clientStyle: "fetch" | "axios"): string {
  if (clientStyle === "axios") {
    return generateAxiosClientFile(operations);
  }

  return generateFetchClientFile(operations);
}

function generateFetchClientFile(operations: GeneratedOperation[]): string {
  const imports = collectImportedTypes(operations);
  const parts = [
    "/* eslint-disable */",
    "// This file was generated by frontend-dev-mcp. Do not edit manually.",
    imports.length > 0 ? `import type { ${imports.join(", ")} } from "./types";` : "",
    "",
    "export type RequestOptions = Omit<RequestInit, \"method\"> & {",
    "  baseUrl?: string;",
    "  query?: object;",
    "};",
    "",
    "function buildPath(pathTemplate: string, pathParams: object = {}): string {",
    "  return pathTemplate.replace(/\\{([^}]+)\\}/g, (_match, key: string) => {",
    "    const value = (pathParams as Record<string, unknown>)[key];",
    "",
    "    if (value === undefined) {",
    "      throw new Error(`Missing path parameter: ${key}`);",
    "    }",
    "",
    "    return encodeURIComponent(String(value));",
    "  });",
    "}",
    "",
    "async function request<T>(path: string, options: RequestOptions & { method: string }): Promise<T> {",
    "  const { baseUrl = \"\", query, ...requestOptions } = options;",
    "  const url = new URL(`${baseUrl}${path}`, baseUrl || \"http://localhost\");",
    "",
    "  for (const [key, value] of Object.entries(query ?? {})) {",
    "    if (value !== undefined) {",
    "      url.searchParams.set(key, String(value));",
    "    }",
    "  }",
    "",
    "  const response = await fetch(baseUrl ? url.toString() : `${url.pathname}${url.search}`, requestOptions);",
    "",
    "  if (!response.ok) {",
    "    throw new Error(`Request failed: ${response.status} ${response.statusText}`);",
    "  }",
    "",
    "  return response.json() as Promise<T>;",
    "}",
    "",
  ];

  for (const operation of operations) {
    parts.push(generateFetchOperation(operation), "");
  }

  return `${parts.filter((part) => part !== undefined).join("\n").trimEnd()}\n`;
}

function generateAxiosClientFile(operations: GeneratedOperation[]): string {
  const imports = collectImportedTypes(operations);
  const parts = [
    "/* eslint-disable */",
    "// This file was generated by frontend-dev-mcp. Do not edit manually.",
    "import type { AxiosInstance, AxiosRequestConfig } from \"axios\";",
    imports.length > 0 ? `import type { ${imports.join(", ")} } from "./types";` : "",
    "",
    "export type AxiosClientOptions = {",
    "  client: AxiosInstance;",
    "  config?: AxiosRequestConfig;",
    "};",
    "",
    "function buildPath(pathTemplate: string, pathParams: object = {}): string {",
    "  return pathTemplate.replace(/\\{([^}]+)\\}/g, (_match, key: string) => {",
    "    const value = (pathParams as Record<string, unknown>)[key];",
    "",
    "    if (value === undefined) {",
    "      throw new Error(`Missing path parameter: ${key}`);",
    "    }",
    "",
    "    return encodeURIComponent(String(value));",
    "  });",
    "}",
    "",
  ];

  for (const operation of operations) {
    parts.push(generateAxiosOperation(operation), "");
  }

  return `${parts.filter((part) => part !== undefined).join("\n").trimEnd()}\n`;
}

function generateFetchOperation(operation: GeneratedOperation): string {
  const signature = getOperationSignature(operation, "RequestOptions", false);
  const pathExpression = operation.pathTypeName
    ? `buildPath("${operation.route}", params.path)`
    : `"${operation.route}"`;
  const requestOptions = getFetchRequestOptions(operation);

  return [
    `export async function ${operation.functionName}(${signature}): Promise<${operation.responseType}> {`,
    `  return request<${operation.responseType}>(${pathExpression}, {`,
    ...requestOptions,
    `    method: "${operation.method.toUpperCase()}",`,
    "  });",
    "}",
  ].join("\n");
}

function generateAxiosOperation(operation: GeneratedOperation): string {
  const signature = getOperationSignature(operation, "AxiosClientOptions", true);
  const pathExpression = operation.pathTypeName
    ? `buildPath("${operation.route}", params.path)`
    : `"${operation.route}"`;
  const requestOptions = getAxiosRequestOptions(operation);

  return [
    `export async function ${operation.functionName}(${signature}): Promise<${operation.responseType}> {`,
    `  const response = await params.options.client.request<${operation.responseType}>({`,
    `    url: ${pathExpression},`,
    `    method: "${operation.method.toUpperCase()}",`,
    ...requestOptions,
    "    ...params.options.config,",
    "  });",
    "",
    "  return response.data;",
    "}",
  ].join("\n");
}

function getOperationSignature(
  operation: GeneratedOperation,
  optionsType: string,
  optionsRequired: boolean
): string {
  const properties: string[] = [];
  const hasRequiredInput = operation.pathTypeName !== undefined || operation.bodyTypeName !== undefined;

  if (operation.pathTypeName) {
    properties.push(`path: ${operation.pathTypeName}`);
  }

  if (operation.queryTypeName) {
    properties.push(`query?: ${operation.queryTypeName}`);
  }

  if (operation.bodyTypeName) {
    properties.push(`body: ${operation.bodyTypeName}`);
  }

  properties.push(`options${optionsRequired ? "" : "?"}: ${optionsType}`);

  if (properties.length === 1) {
    if (optionsRequired) {
      return `params: { options: ${optionsType} }`;
    }

    return `options: ${optionsType} = {}`;
  }

  return `params: { ${properties.join("; ")} }${hasRequiredInput ? "" : " = {}"}`;
}

function getFetchRequestOptions(operation: GeneratedOperation): string[] {
  const options: string[] = [];
  const hasParamsObject =
    operation.pathTypeName !== undefined ||
    operation.queryTypeName !== undefined ||
    operation.bodyTypeName !== undefined;
  const optionsExpression = hasParamsObject ? "params.options" : "options";

  options.push(`    ...${optionsExpression},`);

  if (operation.queryTypeName) {
    options.push("    query: params.query,");
  }

  if (operation.bodyTypeName) {
    options.push("    body: JSON.stringify(params.body),");
    options.push("    headers: {");
    options.push("      \"content-type\": \"application/json\",");
    options.push(`      ...${optionsExpression}?.headers,`);
    options.push("    },");
  }

  return options;
}

function getAxiosRequestOptions(operation: GeneratedOperation): string[] {
  const options: string[] = [];

  if (operation.queryTypeName) {
    options.push("    params: params.query,");
  }

  if (operation.bodyTypeName) {
    options.push("    data: params.body,");
  }

  return options;
}

function generateHooksFile(operations: GeneratedOperation[]): string {
  const imports = operations.map((operation) => operation.functionName).sort();
  const parts = [
    "/* eslint-disable */",
    "// This file was generated by frontend-dev-mcp. Do not edit manually.",
    "import { useQuery } from \"@tanstack/react-query\";",
    imports.length > 0 ? `import { ${imports.join(", ")} } from "./client";` : "",
    "",
  ];

  for (const operation of operations) {
    parts.push(
      `export function use${capitalize(operation.functionName)}Query() {`,
      "  return useQuery({",
      `    queryKey: ["${operation.functionName}"],`,
      `    queryFn: () => ${operation.functionName}({} as never),`,
      "  });",
      "}",
      ""
    );
  }

  return `${parts.filter((part) => part !== undefined).join("\n").trimEnd()}\n`;
}

function getOperationResponseType(operation: Operation): string {
  const response = operation.responses?.["200"] ?? operation.responses?.["201"] ?? operation.responses?.default;
  const schema = response?.content?.["application/json"]?.schema;

  return schema ? schemaToType(schema) : "unknown";
}

function getRequestBodyType(operation: Operation): string | undefined {
  const schema = operation.requestBody?.content?.["application/json"]?.schema;

  return schema ? schemaToType(schema) : undefined;
}

function schemaToType(schema: JsonSchema | undefined): string {
  if (!schema) {
    return "unknown";
  }

  if (schema.$ref) {
    return toTypeName(schema.$ref.split("/").at(-1) ?? "Unknown");
  }

  if (schema.enum && schema.enum.length > 0) {
    return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  }

  if (schema.type === "array") {
    return `${schemaToType(schema.items)}[]`;
  }

  if (schema.type === "integer" || schema.type === "number") {
    return "number";
  }

  if (schema.type === "boolean") {
    return "boolean";
  }

  if (schema.type === "string") {
    return "string";
  }

  if (schema.type === "object" || schema.properties) {
    if (schema.properties && Object.keys(schema.properties).length > 0) {
      const required = new Set(schema.required ?? []);
      const properties = Object.entries(schema.properties)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([propertyName, propertySchema]) => {
          const optional = required.has(propertyName) ? "" : "?";
          return `${toPropertyName(propertyName)}${optional}: ${schemaToType(propertySchema)}`;
        });

      return `{ ${properties.join("; ")} }`;
    }

    if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
      return `Record<string, ${schemaToType(schema.additionalProperties)}>`;
    }

    return "Record<string, unknown>";
  }

  return "unknown";
}

function collectImportedTypes(operations: GeneratedOperation[]): string[] {
  const typeNames = new Set<string>();

  for (const operation of operations) {
    const typeSources = [
      operation.responseType,
      operation.pathTypeName,
      operation.queryTypeName,
      operation.bodyTypeName,
      operation.requestBodyType,
    ].filter((value): value is string => typeof value === "string");

    for (const typeSource of typeSources) {
      for (const match of typeSource.matchAll(/\b[A-Z][A-Za-z0-9_]*\b/g)) {
      if (!["Promise", "Record"].includes(match[0])) {
        typeNames.add(match[0]);
      }
    }
    }
  }

  return [...typeNames].sort();
}

async function writeGeneratedFile(
  outputDir: string,
  absoluteOutputDir: string,
  fileName: string,
  kind: "types" | "client" | "hooks",
  content: string,
  files: GenerateApiTypesOutput["files"]
): Promise<void> {
  const filePath = path.join(absoluteOutputDir, fileName);

  await fs.writeFile(filePath, content, "utf8");
  files.push({
    path: toPosix(path.join(outputDir, fileName)),
    kind,
  });
}

function toOperationFunctionName(operationId: string | undefined, method: HttpMethod, route: string): string {
  if (operationId) {
    return toIdentifier(operationId);
  }

  const routeName = route
    .split("/")
    .filter(Boolean)
    .map((part) => part.replace(/[{}]/g, ""))
    .map(capitalize)
    .join("");

  return toIdentifier(`${method}${routeName || "Root"}`);
}

function toTypeName(value: string): string {
  const identifier = toIdentifier(value);
  return capitalize(identifier);
}

function toIdentifier(value: string): string {
  const parts = value.split(/[^A-Za-z0-9_]+/).filter(Boolean);
  const identifier = parts
    .map((part, index) => (index === 0 ? lowerFirst(part) : capitalize(part)))
    .join("");

  return identifier || "unnamed";
}

function toPropertyName(value: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : JSON.stringify(value);
}

function capitalize(value: string): string {
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}

function lowerFirst(value: string): string {
  return value ? `${value[0].toLowerCase()}${value.slice(1)}` : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}
