import { join } from 'node:path';

// The installer and the installed extension must agree on this tree:
//   <agent-dir>/herdr-dag-studio/integration/generation-NNNNNN/extension.mjs
// with current.json beside the generation directories it names. Both sides
// import this module, so the pointer path cannot drift apart again. It lives
// under src/ because scripts/ is not copied into an installed generation while
// src/ is.
// 中文说明：generation 目录名、解析与指针路径只由本模块定义，安装器与已安装扩展共用，
// 防止两侧对目录/指针格式产生漂移。
const pointerFile = 'current.json';

export function studioDirectory(agentDir) {
  return join(agentDir, 'herdr-dag-studio');
}

export function integrationDirectory(agentDir) {
  return join(studioDirectory(agentDir), 'integration');
}

// Callers pass the integration directory: the installer holds it directly and
// the installed extension derives it from the generation directory it runs in.
export function generationPointer(integrationDir) {
  return join(integrationDir, pointerFile);
}

export const generationPattern = /^generation-(\d+)$/;

export function parseGeneration(value) {
  const match = typeof value === 'string' ? generationPattern.exec(value) : null;
  return match ? Number(match[1]) : undefined;
}

export function generationName(number) {
  return `generation-${String(number).padStart(6, '0')}`;
}

// Find the generation directory segment in a module or directory path.
export function installedGeneration(path) {
  if (typeof path !== 'string') return undefined;
  return path.split(/[\\/]+/).find(segment => parseGeneration(segment) !== undefined);
}
