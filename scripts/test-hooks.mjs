// Module hooks for `npm test` (node --test). They let the tests import the
// app's own TypeScript the way Next.js resolves it:
//   "@/x"          -> src/x
//   "./x"          -> ./x.ts, ./x.tsx or ./x/index.ts
//   "server-only"  -> nothing (it only guards against client bundles)
//   "*.json"       -> the parsed file as the default export
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".mjs"];

function onDisk(base) {
  for (const ext of EXTENSIONS) {
    const file = base + ext;
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  for (const ext of EXTENSIONS.slice(1)) {
    const file = resolvePath(base, "index" + ext);
    if (existsSync(file)) return file;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
  let base = null;
  if (specifier.startsWith("@/")) base = resolvePath(ROOT, "src", specifier.slice(2));
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    base = resolvePath(dirname(fileURLToPath(context.parentURL)), specifier);
  }
  if (base && !base.includes("/node_modules/")) {
    const file = onDisk(base);
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".json")) {
    return { format: "module", shortCircuit: true, source: `export default ${readFileSync(fileURLToPath(url), "utf8")};` };
  }
  // The app's files have no "type" in package.json; say they are ES modules written in TypeScript.
  if (url.startsWith("file:") && /\.(ts|mts)$/.test(url) && !url.includes("/node_modules/")) {
    return nextLoad(url, { ...context, format: "module-typescript" });
  }
  return nextLoad(url, context);
}
