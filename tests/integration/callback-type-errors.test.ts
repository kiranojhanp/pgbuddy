import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

describe("Typed callback diagnostics", () => {
  test("mixed row and join predicates produce a readable overload error", () => {
    const result = spawnSync(
      "bunx",
      [
        "tsc",
        "--noEmit",
        "--strict",
        "--skipLibCheck",
        "--moduleResolution",
        "node",
        "--module",
        "esnext",
        "--target",
        "ES2016",
        "--lib",
        "esnext",
        "--esModuleInterop",
        "tests/fixtures/mixed-and.ts",
      ],
      { encoding: "utf8" }
    );
    const output = `${result.stdout}${result.stderr}`;
    expect(output).toContain("No overload matches this call");
    expect(output).toContain("and");
  }, 30_000);
});
