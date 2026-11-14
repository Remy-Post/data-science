// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CSP } from "../csp.ts";

const here = dirname(fileURLToPath(import.meta.url));

describe("production CSP", () => {
  it("is the one Caddy sends (deploy/vm/Caddyfile.earnings)", () => {
    const caddy = readFileSync(resolve(here, "../../../deploy/vm/Caddyfile.earnings"), "utf8");
    const match = /Content-Security-Policy "([^"]+)"/.exec(caddy);
    expect(match?.[1]).toBe(CSP);
  });
  it("allows no inline script or style and no remote origin", () => {
    expect(CSP).not.toMatch(/unsafe-inline|unsafe-eval|https?:|\*/);
  });
});
