// @vitest-environment node
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("compiler", () => {
  it("npm run typecheck and build use TypeScript 7 (the shared tsc bin is TypeScript 6)", () => {
    const result = spawnSync(process.execPath, [resolve(root, "scripts/tsc.mjs"), "--version"], { cwd: root, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^tsc: TypeScript 7\./m);
    expect(result.stdout).toMatch(/Version 7\./);
  });
});
