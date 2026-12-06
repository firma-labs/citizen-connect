// Loaded with `node --import` before the tests: registers scripts/test-hooks.mjs.
import { register } from "node:module";

register("./test-hooks.mjs", import.meta.url);
