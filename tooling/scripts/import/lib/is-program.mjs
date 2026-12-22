// Tells an entry point whether to run: only when Node was started with it, not when it is imported.
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Whether Node was started with a module, also when the path it was given goes through a symbolic link.
 * @param {string} moduleUrl The module's import.meta.url.
 * @param {string|undefined} [started] The path Node was started with; defaults to process.argv[1].
 * @returns {boolean} True when the module is the program; false when it was imported, or when started is missing or names no file.
 */
export function isProgram(moduleUrl, started = process.argv[1]) {
  return Boolean(started) && existsSync(started) && realpathSync(started) === realpathSync(fileURLToPath(moduleUrl));
}
