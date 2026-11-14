// typescript-eslint and openapi-typescript need the TypeScript JS API, which the native TypeScript 7
// package does not ship. This hook sends their `typescript` imports and requires to
// @typescript/typescript6 (TypeScript 6's API) while `tsc` stays TypeScript 7.
// Preloaded with `node --import` by `npm run lint` and `npm run gen:api`.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === "typescript" ? "@typescript/typescript6" : specifier, context);
  },
});
