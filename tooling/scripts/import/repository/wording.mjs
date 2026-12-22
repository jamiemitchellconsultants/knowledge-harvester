import { scanText } from "../lib/content-scanner.mjs";
import { displayField, visible } from "../lib/safe-text.mjs";

/**
 * What stops a text from being recorded, whoever wrote it. The message never holds the text.
 * @param {unknown} text The text.
 * @param {number} [max] The most characters, when there is a limit.
 * @returns {string|null} The first problem, worded to follow the field's name, or null.
 */
export function textProblem(text, max = Infinity) {
  if (typeof text !== "string" || !text.trim()) return "must say something";
  const [rule] = scanText(text);
  if (rule) return `a secret is suspected (${rule})`;
  if (/[\p{Cc}\u2028\u2029]/u.test(text.trim())) return "must be one line";
  if (visible(text) !== text) return "holds a character that hides or reorders text";
  if (text.trim().length > max) return `is longer than ${max} characters`;
  return null;
}

/**
 * A value from the caller's input as a message can repeat it.
 * @param {unknown} value The value.
 * @returns {string} The value on one line, or words in its place when it is not text, is long or is suspected of holding a secret.
 */
export function quoted(value) {
  if (typeof value !== "string" || !value.trim()) return "(nothing)";
  if (scanText(value).length) return "(withheld: a secret is suspected)";
  return value.length > 200 ? "(a long text)" : displayField(value);
}
