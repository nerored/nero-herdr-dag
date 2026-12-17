import { existsSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';

// Absolute paths that cross a terminal or JSON boundary must not carry C0/C1
// control characters that reflow the screen or split a line-oriented record.
const SAFE_PATH = /^[^\u0000-\u001f\u007f-\u009f]+$/;

export function absolutePath(value) {
  return typeof value === 'string' && isAbsolute(value) && SAFE_PATH.test(value)
    ? resolve(value)
    : undefined;
}

// Resolve a candidate inside a trusted root. The record must already exist as a
// regular JSON file and its real path must stay below the root. Symlinks that
// escape the store are rejected, and no directory is ever opened.
// 中文说明：信任边界——路径必须是绝对路径且不含 C0/C1 控制字符；以真实路径（而非链接名）
// 判断是否仍位于可信根内并确认是普通 .json 文件，符号链接不可逃逸。
export function safeFileWithin(root, candidate, { exists = existsSync, realpath = realpathSync, stat = statSync } = {}) {
  if (!root || !candidate || !isAbsolute(root) || !isAbsolute(candidate)) return undefined;
  if (!SAFE_PATH.test(root) || !SAFE_PATH.test(candidate)) return undefined;
  if (!exists(candidate)) return undefined;
  if (extname(candidate).toLowerCase() !== '.json') return undefined;
  let rootReal;
  try { rootReal = realpath(root); } catch { rootReal = resolve(root); }
  let real;
  try { real = realpath(candidate); } catch { return undefined; }
  // The real target, not the link name, decides whether this is a JSON record.
  if (extname(real).toLowerCase() !== '.json') return undefined;
  try {
    if (!stat(real).isFile()) return undefined;
  } catch {
    return undefined;
  }
  const inside = relative(rootReal, real);
  // Only a whole `..` path segment escapes the root; `..notes.json` is a name.
  const head = inside.split(sep)[0];
  if (!inside || head === '..' || isAbsolute(inside)) return undefined;
  return real;
}
