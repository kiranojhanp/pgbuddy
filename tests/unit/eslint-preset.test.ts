import { describe, expect, test } from "bun:test";

describe("ESLint preset", () => {
  test("warns on deprecated builder forms", () => {
    const preset = require("../../eslint/pgbuddy.cjs") as {
      rules: Record<string, unknown[]>;
    };
    const rule = preset.rules["no-restricted-syntax"];
    expect(rule?.[0]).toBe("warn");
    const selectors = (rule?.slice(1) as Array<{ selector: string }>).map(
      (entry) => entry.selector
    );
    expect(selectors.some((selector) => selector.includes("whereRelated"))).toBe(true);
    expect(selectors.some((selector) => selector.includes("aggregate"))).toBe(true);
    expect(selectors.some((selector) => selector.includes("innerJoin"))).toBe(true);
  });
});
