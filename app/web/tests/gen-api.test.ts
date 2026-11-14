// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "gen-api-"));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function gen(...args: string[]) {
  return spawnSync(process.execPath, [join(root, "scripts/gen-api.mjs"), ...args], { cwd: root, encoding: "utf8" });
}

// A two-line OpenAPI document made for this test; the real schema comes from app/api/v1/openapi.json.
const spec = {
  openapi: "3.1.0",
  info: { title: "test", version: "1" },
  paths: { "/ping": { get: { responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } } } } } } } },
};

describe("npm run gen:api", () => {
  it("stops with a clear message when the OpenAPI document is missing, and writes nothing", () => {
    const out = join(dir, "never.d.ts");
    const result = gen("--input", join(dir, "missing.json"), "--output", out);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("cannot find the OpenAPI document");
    expect(result.stderr).toContain("No schema was written");
    expect(() => readFileSync(out)).toThrow();
  });

  it("reads app/api/v1/openapi.json and writes src/api/schema.d.ts by default, and the checked-in schema is current", () => {
    const text = readFileSync(join(root, "scripts/gen-api.mjs"), "utf8");
    expect(text).toContain('"../api/v1/openapi.json"');
    expect(text).toContain('"src/api/schema.d.ts"');
    const result = gen("--check");
    expect(result.status, result.stderr).toBe(0);
  });

  it("generates types from a document and --check notices when they go stale", () => {
    const input = join(dir, "openapi.json");
    const output = join(dir, "schema.d.ts");
    writeFileSync(input, JSON.stringify(spec));

    const written = gen("--input", input, "--output", output);
    expect(written.status, written.stderr).toBe(0);
    const text = readFileSync(output, "utf8");
    expect(text).toContain("Do not edit");
    expect(text).toMatch(/"\/ping"/);

    expect(gen("--input", input, "--output", output, "--check").status).toBe(0);

    writeFileSync(output, `${text}\n// hand edit\n`);
    const stale = gen("--input", input, "--output", output, "--check");
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("stale");
  });
});
