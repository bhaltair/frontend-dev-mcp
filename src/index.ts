import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  getProjectStructure,
  getProjectStructureSchema,
} from "./tools/getProjectStructure.js";
import { generateApiTypes, generateApiTypesSchema } from "./tools/generateApiTypes.js";
import { checkI18nIssues, checkI18nIssuesSchema } from "./tools/checkI18nIssues.js";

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
