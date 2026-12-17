// Single parser for OmO's `<store>/senpi-task` session layout. Separators are
// normalized once so child-session detection and store-root derivation agree
// on POSIX and Windows paths.
const STORE = '/senpi-task';
const CHILDREN = `${STORE}/children/`;
const CHILD_ID = /^(st_[A-Za-z0-9_-]{1,253})\//;

function normalizePath(value) {
  return typeof value === 'string' ? value.trim().replace(/\\/g, '/') : '';
}

export function isChildSession(path) {
  return normalizePath(path).includes(CHILDREN);
}

export function childTaskId(path) {
  const normalized = normalizePath(path);
  const index = normalized.indexOf(CHILDREN);
  if (index < 0) return undefined;
  return CHILD_ID.exec(normalized.slice(index + CHILDREN.length))?.[1];
}

export function sessionStoreRoot(path) {
  const normalized = normalizePath(path);
  const index = normalized.indexOf(`${STORE}/`);
  if (index >= 0) return normalized.slice(0, index + STORE.length);
  if (normalized === STORE || normalized.endsWith(STORE)) return normalized;
  return undefined;
}
