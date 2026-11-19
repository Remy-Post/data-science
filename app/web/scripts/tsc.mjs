// Runs TypeScript 7's compiler explicitly and prints its version.
//
// `node_modules/.bin/tsc` is not TypeScript 7: @typescript/typescript6 (installed for typescript-eslint and
// openapi-typescript) brings @typescript/old, whose `tsc` bin takes over the shared bin name. Calling the
// `typescript` package's own bin by path avoids that, and the major-version check fails the build if the
// compiler is ever not 7.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pkgPath = require.resolve("typescript/package.json");
const { version } = require(pkgPath);
if (!version.startsWith("7.")) {
  console.error(`tsc: expected TypeScript 7.x, found ${version}`);
  process.exit(1);
}
console.log(`tsc: TypeScript ${version}`);
const result = spawnSync(process.execPath, [join(dirname(pkgPath), "bin", "tsc"), ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(result.status ?? 1);
