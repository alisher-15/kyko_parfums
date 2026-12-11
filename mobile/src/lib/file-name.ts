/**
 * A file name that is safe to save in the app's cache folder: a supplier's name typed by the
 * owner («ИП А/Б») would otherwise make a sub-folder that doesn't exist, and saving would fail.
 * Plain logic, so tests/file-name.test.mjs runs it in Node.
 */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^[.\s]+/, "")
    .trim();
  return cleaned || "file";
}
