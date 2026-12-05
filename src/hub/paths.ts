import path from "node:path";
import { fileURLToPath } from "node:url";

/** The RTM install root (the directory holding package.json), from src/hub or dist/hub alike. */
export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
