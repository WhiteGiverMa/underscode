import "./testing/i18n.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  claudeSkillInvocation,
  dynamicToolTitle,
  dynamicToolSurface,
  formatReadToolLabel,
  isCodeEngineExecTool,
  mergeToolActivityData,
} from "./toolActivity.ts";
import { formatReadToolLabel as formatReadToolCopy } from "./toolActivityCopy.ts";

describe("toolActivity", () => {
  it("keeps script intent separate from the stored tool name and computer surface", () => {
    for (const name of [
      "code-engine.exec",
      "underscode-ce.exec",
      "mcp__underscode-ce__exec",
      "Run mcp_underscode-ce_exec",
      "t3u-0123abcd-underscode-ce_exec",
      "t3u_0123abcd_underscode_ce_exec",
      "t3u-0123abcd-code-engine_exec",
      "t3u_0123abcd_code_engine_exec",
      "t3u-s-0123abcd-code-engine_exec",
      "t3u_s_0123abcd_mcplex_exec",
      "agy-ptc/exec",
      "mcplex.exec",
      "Code-engine.exec",
      "mcp__code-engine__exec",
      "mcp_code-engine_exec",
      "Run mcp_code-engine_exec",
      "Running mcp_code_engine_exec?",
      "code_exec",
      "mcp__remote-pc-mcp-gateway__code_exec",
    ]) {
      expect(dynamicToolTitle(name, { title: " review diff ", code: "sky.click()" }, "exec")).toBe(
        "review diff",
      );
      expect(dynamicToolSurface(name, { code: "sky.click()" })).toBeUndefined();
      expect(
        dynamicToolTitle(name, { code: "\n  // compare revisions\nreturn 1" }, "code-engine.exec"),
      ).toBe("compare revisions");
      expect(dynamicToolTitle(name, { code: "\nconst   n = 7;\nreturn n" })).toBe("const n = 7;");
      expect(dynamicToolTitle(name, {}, "exec")).toBe(name);
    }
    for (const name of [
      "exec",
      "other.exec",
      "t3u-xxxx1234-underscode-ce_exec",
      "underscode-ce.docs",
      "some-underscode-ce_exec",
      "mcp__other__code_exec",
      "code-engine.docs",
      "Run mcp_code-engine_docs",
    ])
      expect(dynamicToolTitle(name, { title: "no" })).toBeUndefined();
  });

  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it("formats SKILL.md reads consistently across POSIX/Windows paths and extraCount", () => {
    expect(formatReadToolLabel("skills/foo/SKILL.md")).toBe("Read skill skills/foo/SKILL.md");
    expect(formatReadToolLabel("C:\\Users\\dev\\skills\\bar\\skill.md", 2)).toBe(
      "Read skill C:\\Users\\dev\\skills\\bar\\skill.md +2 more",
    );
    expect(formatReadToolCopy("skills/foo/SKILL.md")).toBe("Read skill skills/foo/SKILL.md");
    expect(formatReadToolCopy("skills/foo/SKILL.md", 1)).toBe(
      "Read skill skills/foo/SKILL.md +1 more",
    );
    expect(formatReadToolLabel("skills/foo/my-skill.md")).toBe("Read skills/foo/my-skill.md");
  });

  it("resolves both Claude Skill and OpenCode skill invocations including legacy output playback", () => {
    expect(dynamicToolTitle("Skill", { skill: "commit", args: "-m fix" })).toBe("Skill: commit");
    expect(dynamicToolTitle("skill", { id: "celestia-vibemode", name: "Vibe Mode" })).toBe(
      "Skill: Vibe Mode",
    );
    expect(
      dynamicToolTitle(
        "skill",
        { id: "celestia-vibemode" },
        "skill",
        '<skill_content name="Vibe Mode">\n# Vibe Mode\n</skill_content>',
      ),
    ).toBe("Skill: Vibe Mode");
    expect(claudeSkillInvocation("skill", { id: "celestia-vibemode" })).toEqual({
      name: "celestia-vibemode",
      args: undefined,
    });
  });

  it("recognizes OpenCode built-in Code Mode execute only when driver is opencode", () => {
    expect(isCodeEngineExecTool("execute", "opencode")).toBe(true);
    expect(isCodeEngineExecTool("Execute", "opencode")).toBe(true);
    expect(isCodeEngineExecTool("execute")).toBe(false);
    expect(isCodeEngineExecTool("execute", "codex")).toBe(false);

    expect(
      dynamicToolTitle(
        "execute",
        { code: "// parallel probe\nconst res = await tools.session.peers({});" },
        "Execute",
        undefined,
        "opencode",
      ),
    ).toBe("parallel probe");
    expect(
      dynamicToolTitle(
        "execute",
        { code: "const { currentSessionID } = await tools.session.peers({});\nreturn 1;" },
        "execute",
        undefined,
        "opencode",
      ),
    ).toBe("const { currentSessionID } = await tools.session.peers({});");
    expect(dynamicToolTitle("execute", {}, "execute", undefined, "opencode")).toBe("Execute");
    expect(dynamicToolTitle("execute", { code: "return 1;" }, "execute")).toBeUndefined();
  });

  it("applies full code-engine exec title priority with toolSummary fallback and nested Arguments", () => {
    // 1. input.title beats comment, toolSummary, code, and retainedTitle
    expect(
      dynamicToolTitle(
        "code-engine.exec",
        {
          title: "  Inspect build config  ",
          code: "// comment intent\nconst cfg = fs.read('package.json');",
          toolSummary: "Read build config",
        },
        "retained fallback",
      ),
    ).toBe("Inspect build config");

    // 2. Leading // comment beats toolSummary and non-comment code
    expect(
      dynamicToolTitle(
        "code-engine.exec",
        {
          title: "   ",
          code: "\n  //   Compare   git revisions  \nconst diff = await git.diff();",
          toolSummary: "Compare revisions via summary",
        },
        "retained fallback",
      ),
    ).toBe("Compare git revisions");

    // 3. toolSummary beats non-comment first line and handles empty // comment / missing code / multiline / truncation
    expect(
      dynamicToolTitle(
        "code-engine.exec",
        {
          code: "const files = await search.glob('**/*.ts');\nreturn files.length;",
          toolSummary: "  List   TypeScript\nfiles  ",
        },
        "retained fallback",
      ),
    ).toBe("List TypeScript files");
    expect(
      dynamicToolTitle("code-engine.exec", {
        code: "//   \nconst x = 1;",
        toolSummary: "Check repository state",
      }),
    ).toBe("Check repository state");
    expect(
      dynamicToolTitle("code-engine.exec", {
        toolSummary: "Summarize open branches",
      }),
    ).toBe("Summarize open branches");
    const longSummary = `${"a".repeat(130)} tail`;
    expect(
      dynamicToolTitle("code-engine.exec", {
        code: "return 1;",
        toolSummary: longSummary,
      }),
    ).toBe(`${"a".repeat(119)}…`);

    // 4. Non-comment first line beats retainedTitle when toolSummary is absent or blank
    expect(
      dynamicToolTitle(
        "code-engine.exec",
        {
          code: "\n  const   status = await git.status();\nreturn status;",
          toolSummary: "  \n\t ",
        },
        "retained fallback",
      ),
    ).toBe("const status = await git.status();");

    // 5. retainedTitle / toolName fallback when no title, comment, toolSummary, or code
    expect(dynamicToolTitle("code-engine.exec", { toolSummary: "   " }, "Custom retained")).toBe(
      "Custom retained",
    );
    expect(dynamicToolTitle("code-engine.exec", { code: "//   " }, "exec")).toBe(
      "code-engine.exec",
    );

    // Nested Arguments / arguments shapes (e.g. Antigravity call_mcp_tool or wrapper payloads)
    expect(
      dynamicToolTitle("code-engine.exec", {
        ServerName: "code-engine",
        ToolName: "exec",
        Arguments: { code: "const n = 1;\nreturn n;" },
        toolSummary: "Check nested Arguments summary",
      }),
    ).toBe("Check nested Arguments summary");
    expect(
      dynamicToolTitle("code-engine.exec", {
        Arguments: { code: "// Nested comment\nreturn 1;" },
        toolSummary: "Outer summary",
      }),
    ).toBe("Nested comment");
    expect(
      dynamicToolTitle("code-engine.exec", {
        Arguments: { title: "Nested explicit title", code: "// Nested comment\nreturn 1;" },
        toolSummary: "Outer summary",
      }),
    ).toBe("Nested explicit title");
    expect(
      dynamicToolTitle("code-engine.exec", {
        arguments: { code: "return 42;", toolSummary: "Inner arguments summary" },
      }),
    ).toBe("Inner arguments summary");
    expect(
      dynamicToolTitle("code-engine.exec", {
        Arguments: { code: "return 42;" },
      }),
    ).toBe("return 42;");
  });
});
