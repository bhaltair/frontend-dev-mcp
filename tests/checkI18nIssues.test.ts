import { describe, expect, it } from "vitest";
import { checkI18nIssues } from "../src/tools/checkI18nIssues.js";

describe("checkI18nIssues", () => {
  it("detects missing keys, unused keys, and hardcoded text", async () => {
    const result = await checkI18nIssues({
      rootDir: "tests/fixtures/i18n-missing-keys",
      localeDir: "src/locales",
      defaultLocale: "en",
    });

    expect(result.localeDir).toBe("src/locales");
    expect(result.locales).toEqual(["en", "zh-CN"]);
    expect(result.missingKeys).toEqual([
      { locale: "zh-CN", key: "common.cancel", basedOn: "en" },
      { locale: "zh-CN", key: "ignored.file", basedOn: "en" },
      { locale: "zh-CN", key: "ignored.title", basedOn: "en" },
      { locale: "zh-CN", key: "profile.title", basedOn: "en" },
      { locale: "zh-CN", key: "settings.title", basedOn: "en" },
    ]);
    expect(result.hardcodedTexts).toEqual([
      { file: "src/App.tsx", text: "编辑", line: 17 },
      { file: "src/App.tsx", text: "保存", line: 17 },
      { file: "src/App.tsx", text: "删除", line: 18 },
    ]);
    expect(result.unusedKeys).toEqual([
      { locale: "en", key: "common.cancel" },
      { locale: "en", key: "ignored.file" },
      { locale: "en", key: "ignored.title" },
    ]);
    expect(result.summary).toContain("发现 5 个缺失 key");
    expect(result.summary).toContain("3 处硬编码文案");
    expect(result.summary).toContain("3 个未使用 key");
  });

  it("honors disabled checks", async () => {
    const result = await checkI18nIssues({
      rootDir: "tests/fixtures/i18n-missing-keys",
      localeDir: "src/locales",
      checkHardcodedText: false,
      checkMissingKeys: false,
      checkUnusedKeys: false,
    });

    expect(result.missingKeys).toEqual([]);
    expect(result.hardcodedTexts).toEqual([]);
    expect(result.unusedKeys).toEqual([]);
  });

  it("throws a clear error when the locale directory is missing", async () => {
    await expect(
      checkI18nIssues({
        rootDir: "tests/fixtures/i18n-missing-keys",
        localeDir: "src/missing-locales",
      })
    ).rejects.toThrow("Locale directory not found");
  });
});
