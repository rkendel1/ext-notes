// The extension hosts the compiled application itself: this builds felt-transcribe.app (the artifact an AppBoundry
// or FeltKit instance runs) and copies its manifest.json and module.wasm, byte for byte, into public/app/ (git-ignored),
// where the extension's browser artifact host loads them. Nothing about the application is built twice or differently
// for the extension; the sha256 printed here is the module's in both places.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

rmSync("public/app", { recursive: true, force: true }); // never inside the artifact's own frontend files
execFileSync(process.execPath, [join("node_modules", "@feltdb", "feltkit", "bin", "feltkit.js"), "build", "--target", "appboundry"], { stdio: "inherit" });
const manifest = JSON.parse(readFileSync("felt-transcribe.app/manifest.json", "utf8"));
mkdirSync("public/app", { recursive: true });
copyFileSync("felt-transcribe.app/manifest.json", "public/app/manifest.json");
copyFileSync(join("felt-transcribe.app", manifest.module.path), join("public/app", manifest.module.path));
const digest = createHash("sha256").update(readFileSync(join("public/app", manifest.module.path))).digest("hex");
if (digest !== manifest.module.sha256) throw new Error("public/app's module does not match the artifact's manifest.");
console.log(`application -> public/app (module sha256:${digest.slice(0, 16)}…, the artifact's)`);
