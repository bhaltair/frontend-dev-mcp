import { describe, expect, it } from "vitest";
import { getProjectStructure } from "../src/tools/getProjectStructure.js";

describe("getProjectStructure", () => {
  it("detects a Vite React project structure", async () => {
    const result = await getProjectStructure({
      rootDir: "tests/fixtures/vite-react-basic",
    });

    expect(result).toMatchObject({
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
      configFiles: [
        { name: "package.json", path: "package.json" },
        { name: "vite.config.ts", path: "vite.config.ts" },
      ],
    });
    expect(result.summary).toContain("项目使用 Vite React");
    expect(result.summary).toContain("pnpm");
    expect(result.summary).toContain("检测到 1 个路由");
  });

  it("detects a Next.js App Router project structure", async () => {
    const result = await getProjectStructure({
      rootDir: "tests/fixtures/next-app-router",
    });

    expect(result.framework).toBe("nextjs");
    expect(result.packageManager).toBe("npm");
    expect(result.routes).toEqual([
      { path: "/", file: "src/app/page.tsx", kind: "page" },
      { path: "/settings", file: "src/app/settings/page.tsx", kind: "page" },
    ]);
    expect(result.configFiles).toContainEqual({ name: "next.config.js", path: "next.config.js" });
  });

  it("omits optional sections when disabled", async () => {
    const result = await getProjectStructure({
      rootDir: "tests/fixtures/vite-react-basic",
      includeRoutes: false,
      includeModules: false,
      includeConfigs: false,
    });

    expect(result.routes).toBeUndefined();
    expect(result.modules).toBeUndefined();
    expect(result.configFiles).toBeUndefined();
  });
});
