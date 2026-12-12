// Builds dist/: the ESM library with type declarations, the minified script-tag bundle and the service worker.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const banner = `/*! ${pkg.name} ${pkg.version} | MIT License | Copyright (c) 2026 EYZ Media */`;
const common = { bundle: true, target: "es2020", platform: "browser", legalComments: "none", banner: { js: banner }, logLevel: "warning" };

rmSync("dist", { recursive: true, force: true });

await build({ ...common, entryPoints: ["src/index.ts"], format: "esm", outfile: "dist/index.js", sourcemap: true });
await build({ ...common, entryPoints: ["src/global.ts"], format: "iife", outfile: "dist/eyzflow-push.min.js", minify: true, sourcemap: true });
await build({ ...common, entryPoints: ["src/sw/entry.ts"], format: "iife", outfile: "dist/eyzflow-push-sw.js", minify: false });

execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
console.log("Built dist/index.js, dist/eyzflow-push.min.js, dist/eyzflow-push-sw.js and type declarations.");
