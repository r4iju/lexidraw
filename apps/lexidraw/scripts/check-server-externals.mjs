// Vercel's Node 24 functions run with require(esm) disabled. Packages that
// Next keeps external (not bundled by Turbopack) are therefore loaded with a
// plain CommonJS require() at runtime, and any ESM-only module in their
// dependency graph crashes the function with ERR_REQUIRE_ESM. That took the
// dashboard down when jsdom pulled in an ESM-only encoding library. This check
// loads each external the same way the function will, so a bad bump fails the
// build instead of production.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);

// Externals that ship as CommonJS and are loaded on the server. Add a package
// here when it lands in `serverExternalPackages` or Next's default external
// list and is imported from server code.
const SERVER_EXTERNALS = ["@resvg/resvg-js"];

// The API functions load the drawing and article modules. Check the emitted
// entries so a bundled parser becoming an ESM external fails the build too.
const BUILT_ENTRIES = [
  ".next/server/app/api/v1/[...trpc]/route.js",
  ".next/server/app/api/trpc/[trpc]/route.js",
];
const entries = process.argv.includes("--built")
  ? BUILT_ENTRIES.map((path) => [path, resolve(path)])
  : SERVER_EXTERNALS.map((name) => [name, require.resolve(name)]);

let failed = false;
for (const [name, entry] of entries) {
  const result = spawnSync(
    process.execPath,
    [
      "--no-experimental-require-module",
      "-e",
      "require(process.argv[1])",
      entry,
    ],
    { encoding: "utf8" },
  );
  if (result.status === 0) {
    console.log(`[check-server-externals] ${name}: loads without require(esm)`);
    continue;
  }
  failed = true;
  console.error(
    `[check-server-externals] ${name} failed under Vercel's CommonJS loader:\n${result.stderr}`,
  );
}

process.exit(failed ? 1 : 0);
