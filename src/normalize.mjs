import { clean, graphemeSlice } from './text.mjs';

// One implementation per primitive. The snapshot model, the host task store,
// the evidence adapters and the run summary all read the same producer fields,
// so a value must not mean two different things depending on which module
// normalized it first.
// 中文说明：这是文本/数值/时间归一化的唯一入口；所有来源（快照、宿主任务、证据、汇总）
// 必须经过同一规则，避免同一字段在不同模块得到不同含义。

// Host text is cleaned, trimmed, then cut on a grapheme boundary so a
// surrogate pair or ZWJ cluster is never split. Whitespace-only text is
// absent, not an empty string.
export const text = (value, limit = 4096) => {
  if (typeof value !== 'string') return undefined;
  const valueText = clean(value).trim();
  return valueText ? graphemeSlice(valueText, limit) : undefined;
};

export const number = value => (Number.isFinite(value) ? value : undefined);

export const integer = value => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);

export const iso = value => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
};

export const byteLength = value => Buffer.byteLength(value, 'utf8');

export const defined = object => Object.fromEntries(
  Object.entries(object).filter(([, value]) => value !== undefined),
);
