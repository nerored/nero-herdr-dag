import { homedir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { normalizeLanguage, t } from './i18n.mjs';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// A frame measures the same labels, borders, glyphs and padding hundreds of
// times: the profile of a 120x40 demo frame put grapheme segmentation and
// width measurement at roughly half of all self time. These bounded caches
// keep the pure result of each string and drop the oldest entry at the cap, so
// a long-lived viewer cannot grow without limit on unique log lines.
// 中文说明：清理/测量缓存按固定 FIFO 上限裁剪，避免长会话因唯一日志行无限增长；
// 所有截断都遵守字素边界，不会拆开代理对或 ZWJ 组合。
const CACHE_LIMIT = 4096;
const CHAR_WIDTH_LIMIT = 1024;
const cleanCache = new Map();
const segmentCache = new Map();
const charWidthCache = new Map();
const widthCache = new Map();

const TEXT_CACHE_LIMITS = Object.freeze({
  clean: CACHE_LIMIT,
  segments: CACHE_LIMIT,
  charWidth: CHAR_WIDTH_LIMIT,
  width: CACHE_LIMIT,
});

// Read-only sizes for scripts/bench.mjs and the memory-bound tests. Each map
// evicts its oldest inserted entry at the limit; labels are a finite input in
// practice, so FIFO order is the cheapest correct bound here.
export function textCacheStats() {
  return {
    limits: TEXT_CACHE_LIMITS,
    sizes: {
      clean: cleanCache.size,
      segments: segmentCache.size,
      charWidth: charWidthCache.size,
      width: widthCache.size,
    },
  };
}

function cached(map, key, compute, limit = CACHE_LIMIT) {
  const hit = map.get(key);
  if (hit !== undefined) return hit;
  const value = compute();
  if (map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

// Format characters that occupy no terminal cell. They are dropped rather than
// replaced by a space so text measurement matches what the terminal paints.
function zeroWidthFormat(cp) {
  return cp === 0x00ad || cp === 0x180e ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x2060 && cp <= 0x2064) ||
    cp === 0xfeff || (cp >= 0xe0000 && cp <= 0xe007f);
}

// A code-unit slice can end inside a surrogate pair or an emoji/ZWJ cluster,
// leaving invalid Unicode in persisted excerpts. Keep whole graphemes only.
// The limit stays a code-unit budget so callers keep their historical cap.
// Segment the raw value: segments() cleans its input, and a caller that has
// already cleaned must not have its clusters rewritten a second time.
export function graphemeSlice(value, limit) {
  if (value.length <= limit) return value;
  let out = '';
  for (const { segment } of segmenter.segment(value)) {
    if (out.length + segment.length > limit) break;
    out += segment;
  }
  return out;
}

export function clean(value) {
  const key = String(value ?? '');
  return cached(cleanCache, key, () => {
    const text = stripVTControlCharacters(key);
    let out = '';
    for (const character of text) {
      const cp = character.codePointAt(0);
      if (zeroWidthFormat(cp)) continue;
      const forbidden = (cp >= 0 && cp <= 0x1f) || (cp >= 0x7f && cp <= 0x9f) ||
        (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
      out += forbidden ? ' ' : character;
    }
    return out;
  });
}

export function segments(text) {
  const key = String(text ?? '');
  return cached(segmentCache, key, () => [...segmenter.segment(clean(key))].map(part => part.segment));
}

export function charWidth(segment) {
  if (!segment) return 0;
  return cached(charWidthCache, segment, () => measureCharWidth(segment), CHAR_WIDTH_LIMIT);
}

function measureCharWidth(segment) {
  // Base character of the grapheme; combining marks do not change its width.
  const base = [...segment].find(character => !/\p{Mark}/u.test(character));
  if (!base) return 0;
  // Format characters such as ZWSP and soft hyphen advance the cursor by zero.
  if (/\p{Cf}/u.test(base)) return 0;
  // VS15 forces text presentation (width 1); VS16 forces emoji presentation (width 2).
  if (segment.includes('\uFE0E')) return 1;
  if (segment.includes('\uFE0F')) return 2;
  // Extended_Pictographic also covers text-default symbols such as ⚙, ⚠, and ▶,
  // which terminals render one cell wide. Only default-emoji codepoints are wide.
  if (/\p{Emoji_Presentation}/u.test(base)) return 2;
  const cp = base.codePointAt(0);
  if (cp >= 0x1100 && (
    cp <= 0x115f || cp === 0x2329 || cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    cp >= 0x20000
  )) return 2;
  return 1;
}

export function width(text) {
  const key = String(text ?? '');
  return cached(widthCache, key, () => {
    let total = 0;
    for (const segment of segments(key)) total += charWidth(segment);
    return total;
  });
}

export function fit(text, columns, pad = false) {
  const source = clean(text);
  if (columns <= 0) return '';
  const sourceWidth = width(source);
  if (sourceWidth <= columns) return pad ? source + ' '.repeat(columns - sourceWidth) : source;
  const limit = columns - 1;
  let out = '';
  let used = 0;
  for (const segment of segments(source)) {
    const size = charWidth(segment);
    if (used + size > limit) break;
    out += segment;
    used += size;
  }
  const result = `${out}…`;
  return pad ? result + ' '.repeat(Math.max(0, columns - width(result))) : result;
}

export function fitTail(text, columns) {
  const source = clean(text);
  if (columns <= 0) return '';
  if (width(source) <= columns) return source;
  const limit = columns - 1;
  const kept = [];
  let used = 0;
  // segments() is cached and shared: reverse a copy, never the cached array.
  for (const segment of [...segments(source)].reverse()) {
    const size = charWidth(segment);
    if (used + size > limit) break;
    kept.unshift(segment);
    used += size;
  }
  return `…${kept.join('')}`;
}

// Shared break rule for plain and styled wrapping: each token carries its own
// display width (and optionally a style object). Tokens stay whole, spaces are
// the only break points, and a break space is dropped from the continuation.
export function wrapTokens(tokens, columns) {
  if (columns <= 0) return [[]];
  const result = [];
  let line = [];
  let lineWidth = 0;
  const sumWidth = items => items.reduce((total, item) => total + item.width, 0);
  for (const token of tokens) {
    const size = token.width;
    if (line.length && lineWidth + size > columns) {
      let space = -1;
      for (let index = line.length - 1; index >= 0; index--) {
        if (line[index].text === ' ') { space = index; break; }
      }
      if (space > 0 && token.text !== ' ') {
        result.push(line.slice(0, space));
        line = line.slice(space + 1);
        lineWidth = sumWidth(line);
      } else {
        result.push(line);
        line = [];
        lineWidth = 0;
      }
      if (line.length && lineWidth + size > columns) {
        result.push(line);
        line = [];
        lineWidth = 0;
      }
      // The overflowing token was the break space itself: drop it so the
      // continuation line starts flush instead of one cell in.
      if (token.text === ' ') continue;
    }
    line.push(token);
    lineWidth += size;
  }
  result.push(line);
  return result;
}

// Truncate a token line to `columns` cells, ending with an ellipsis that keeps
// the tone of the last kept token.
export function ellipsizeTokens(tokens, columns) {
  if (columns <= 0) return [];
  const limit = columns - 1;
  const kept = [];
  let used = 0;
  for (const token of tokens) {
    if (used + token.width > limit) break;
    kept.push(token);
    used += token.width;
  }
  const style = kept.at(-1)?.style ?? tokens[0]?.style ?? {};
  kept.push({ text: '…', style, width: 1 });
  return kept;
}

export function wrap(text, columns) {
  const tokens = segments(text).map(segment => ({ text: segment, width: charWidth(segment) }));
  return wrapTokens(tokens, columns).map(line => line.map(token => token.text).join(''));
}

export function padEnd(text, columns) {
  return fit(text, columns, true);
}

export function padStart(text, columns) {
  const source = fit(text, columns);
  return ' '.repeat(Math.max(0, columns - width(source))) + source;
}

export function center(text, columns) {
  const source = fit(text, columns);
  const left = Math.max(0, Math.floor((columns - width(source)) / 2));
  return ' '.repeat(left) + source + ' '.repeat(Math.max(0, columns - left - width(source)));
}

export function percentBar(percent, columns, { filled = '█', empty = '░' } = {}) {
  if (columns <= 0) return '';
  const value = Math.max(0, Math.min(100, Number(percent) || 0));
  const full = Math.round((value / 100) * columns);
  return filled.repeat(full) + empty.repeat(Math.max(0, columns - full));
}

export function sparkline(values, maxWidth = 24) {
  const source = (Array.isArray(values) ? values : [])
    .filter(value => Number.isFinite(value))
    .slice(-maxWidth);
  if (!source.length) return '';
  const min = Math.min(...source);
  const max = Math.max(...source);
  const glyphs = '▁▂▃▄▅▆▇█';
  return source.map(value => {
    if (max === min) return glyphs[Math.floor(glyphs.length / 2)];
    const index = Math.min(glyphs.length - 1, Math.max(0, Math.round(((value - min) / (max - min)) * (glyphs.length - 1))));
    return glyphs[index];
  }).join('');
}

export function clock(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

// Display-home shortening and the shared subject labels are neutral formatting
// used by graph cells, panels, and details. They live here so low-level
// painters never depend upward on the details/frame composition modules.
export function shortPath(value, home = homedir()) {
  if (typeof value !== 'string' || !value) return undefined;
  if (home && value === home) return '~';
  if (home && value.startsWith(`${home}/`)) return `~/${value.slice(home.length + 1)}`;
  return value;
}

export function agentLabel(entity, language) {
  const entry = entity?.provenance?.agent;
  if (!entity?.agent) {
    if (entity?.category && entry?.kind === 'derived') {
      return t(language, 'agentCategory', { value: entity.category });
    }
    return t(language, 'agentNotRecorded');
  }
  if (entry?.kind === 'derived' && entry.from === 'category') {
    return t(language, 'agentCategory', { value: entity.agent });
  }
  if (entry?.kind === 'derived' && entry.from === 'agent_type') {
    return t(language, 'agentType', { value: entity.agent });
  }
  return entity.agent;
}

export function modelLabel(entity, language) {
  return entity?.model ?? t(language, 'modelNotRecorded');
}

// Host suspension reasons are enum codes; localize the known ones and keep an
// unknown code verbatim so a newer host reason is still shown.
const SUSPENSION_REASON_KEYS = Object.freeze({
  session_quit: 'suspension_session_quit',
  daemon_unavailable: 'suspension_daemon_unavailable',
  own_host_unreachable: 'suspension_own_host_unreachable',
  host_incompatible: 'suspension_host_incompatible',
  revival_deferred: 'suspension_revival_deferred',
  idle_evicted: 'suspension_idle_evicted',
  handoff_parked: 'suspension_handoff_parked',
  host_draining: 'suspension_host_draining',
  store_index_unavailable: 'suspension_store_index_unavailable',
});

export function suspensionReasonLabel(language, reason) {
  if (typeof reason !== 'string' || !reason) return undefined;
  const key = SUSPENSION_REASON_KEYS[reason];
  return key ? t(language, key) : reason;
}

// The header age must survive 54 columns, so it uses the largest whole unit
// (8h, 5m, 3s) instead of the full h/m/s clock form. The detail surfaces keep
// the exact clock where precision is useful.
export function compactAge(ms, language) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const zh = language === 'zh' || language === 'zh-cn';
  if (total >= 3600) return `${Math.floor(total / 3600)}${zh ? '小时' : 'h'}`;
  if (total >= 60) return `${Math.floor(total / 60)}${zh ? '分' : 'm'}`;
  return `${total}${zh ? '秒' : 's'}`;
}

export function compactDuration(ms, language = 'en') {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  const units = normalizeLanguage(language) === 'zh'
    ? { h: '小时', m: '分', s: '秒' }
    : { h: 'h', m: 'm', s: 's' };
  return [
    hours ? `${hours}${units.h}` : '',
    hours || minutes ? `${minutes}${units.m}` : '',
    `${seconds}${units.s}`,
  ].filter(Boolean).join(' ');
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function truncateMiddle(text, columns) {
  const source = clean(text);
  if (columns <= 0) return '';
  if (width(source) <= columns) return source;
  // Too narrow for a head, a separator, and a tail: one ellipsis is the only
  // honest content that fits.
  if (columns <= 3) return '…';
  const budget = columns - 1;
  const parts = segments(source);
  let head = '';
  let headWidth = 0;
  for (const part of parts) {
    const size = charWidth(part);
    if (headWidth + size > Math.floor(budget / 2)) break;
    head += part;
    headWidth += size;
  }
  const tail = [];
  let tailWidth = 0;
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index];
    const size = charWidth(part);
    if (tailWidth + size > budget - headWidth) break;
    tail.unshift(part);
    tailWidth += size;
  }
  return `${head}…${tail.join('')}`;
}
