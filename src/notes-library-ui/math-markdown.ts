/**
 * Pure LaTeX / KaTeX Markdown parsing, normalization, and round-trip helpers
 * shared between the TipTap WYSIWYG live editor and the Markdown reader.
 *
 * Zero DOM or React dependencies so every edge case can be directly unit-tested.
 */

export type InlineMathMatch = {
  raw: string;
  latex: string;
  doubleDollar: boolean;
};

export type InlineMathEndMatch = InlineMathMatch & {
  start: number;
};

const QUOTE_PREFIX_RE = /^([ \t]*(?:>[ \t]?)+)/;
const LIST_MARKER_RE = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/;
const FENCE_MARKER_RE = /^(`{3,}|~{3,})(.*)$/;
const MATH_FENCE_INFO_RE = /^[ \t]*(?:math|latex|katex)[ \t]*$/i;

type PrefixInfo = {
  quotePrefix: string;
  quoteDepth: number;
  indent: string;
  indentWidth: number;
  fullPrefix: string;
  rest: string;
};

function indentWidthOf(ws: string): number {
  let width = 0;
  for (const ch of ws) width += ch === '\t' ? 4 : 1;
  return width;
}

function parseLinePrefix(line: string): PrefixInfo {
  const quoteMatch = QUOTE_PREFIX_RE.exec(line);
  const quotePrefix = quoteMatch ? quoteMatch[1] : '';
  const quoteDepth = quotePrefix ? (quotePrefix.match(/>/g)?.length ?? 0) : 0;
  const afterQuote = quotePrefix ? line.slice(quotePrefix.length) : line;
  const indentMatch = /^([ \t]*)(.*)$/.exec(afterQuote);
  const indent = indentMatch ? indentMatch[1] : '';
  const rest = indentMatch ? indentMatch[2] : afterQuote;
  return {
    quotePrefix,
    quoteDepth,
    indent,
    indentWidth: indentWidthOf(indent),
    fullPrefix: quotePrefix + indent,
    rest,
  };
}

function stripQuoteDepth(line: string, quoteDepth: number): { matched: boolean; rest: string } {
  if (quoteDepth === 0) return { matched: true, rest: line };
  let rest = line;
  for (let d = 0; d < quoteDepth; d += 1) {
    const m = /^[ \t]*>[ \t]?/.exec(rest);
    if (!m) return { matched: false, rest: line };
    rest = rest.slice(m[0].length);
  }
  return { matched: true, rest };
}

function matchFenceOpener(rest: string): { char: string; len: number; info: string } | null {
  const m = FENCE_MARKER_RE.exec(rest);
  if (!m) return null;
  const marker = m[1];
  const info = m[2];
  // CommonMark: backtick fence info strings cannot contain backticks (prevents inline ```code```)
  if (marker[0] === '`' && info.includes('`')) return null;
  return { char: marker[0], len: marker.length, info };
}

function isFenceCloser(rest: string, fenceChar: string, fenceLen: number): boolean {
  if (!rest.startsWith(fenceChar)) return false;
  let count = 0;
  while (count < rest.length && rest[count] === fenceChar) count += 1;
  if (count < fenceLen) return false;
  return /^[ \t]*$/.test(rest.slice(count));
}

function dedentBodyLines(lines: string[]): string[] {
  const cleaned = trimBlankOuterLines(lines);
  let minSpaces = Infinity;
  for (const line of cleaned) {
    if (line.trim() === '') continue;
    const expanded = line.replace(/\t/g, '  ');
    const leading = expanded.length - expanded.trimStart().length;
    if (leading < minSpaces) minSpaces = leading;
  }
  if (!Number.isFinite(minSpaces) || minSpaces <= 0) return cleaned;
  return cleaned.map((line) => {
    if (line.trim() === '') return '';
    let removed = 0;
    let idx = 0;
    while (idx < line.length && removed < minSpaces) {
      if (line[idx] === ' ') {
        removed += 1;
        idx += 1;
      } else if (line[idx] === '\t') {
        removed += 2;
        idx += 1;
      } else {
        break;
      }
    }
    return line.slice(idx);
  });
}

export function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function findUnescapedDoubleDollar(text: string, fromIndex = 0): number {
  let idx = text.indexOf('$$', fromIndex);
  while (idx !== -1) {
    if (!isEscapedAt(text, idx)) return idx;
    idx = text.indexOf('$$', idx + 2);
  }
  return -1;
}

function endsWithUnescapedDoubleDollar(line: string): { matched: boolean; before: string } {
  const trimmedRight = line.replace(/[ \t]+$/, '');
  if (!trimmedRight.endsWith('$$')) return { matched: false, before: line };
  const closeIdx = trimmedRight.length - 2;
  if (isEscapedAt(trimmedRight, closeIdx)) return { matched: false, before: line };
  return { matched: true, before: trimmedRight.slice(0, closeIdx) };
}

function trimBlankOuterLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === '') start += 1;
  while (end > start && lines[end - 1].trim() === '') end -= 1;
  return lines.slice(start, end);
}

/**
 * Normalize standalone display-math blocks (outside code fences), including
 * blocks nested inside ordered/unordered lists (any indentation depth) and
 * blockquotes (`> `):
 * - Single-line: `$$f_s \ge 2 \times f_{\max}$$`
 * - Multi-line with standalone delimiters: `$$\n...\n$$` (even with blank lines inside)
 * - Multi-line with content on opening/closing delimiter lines: `$$a +\nb$$`
 *
 * When `target === 'editor'`, emits fenced ```` ```math ```` blocks for TipTap
 * with matching container prefixes on every line so list/blockquote fences never break.
 * When `target === 'reader'`, emits canonical multi-line `$$\n...\n$$` blocks so
 * `remark-math` renders standalone single-line `$$...$$` as centered display math.
 */
function normalizeDisplayMath(markdown: string, target: 'editor' | 'reader'): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceQuoteDepth = 0;
  const inListAtQuoteDepth = new Set<number>();

  const updateListContext = (info: PrefixInfo) => {
    if (info.rest.length === 0) return;
    for (const depth of inListAtQuoteDepth) {
      if (depth > info.quoteDepth) inListAtQuoteDepth.delete(depth);
    }
    if (LIST_MARKER_RE.test(info.rest) && (info.indentWidth <= 3 || inListAtQuoteDepth.has(info.quoteDepth))) {
      inListAtQuoteDepth.add(info.quoteDepth);
    } else if (info.indentWidth === 0) {
      inListAtQuoteDepth.delete(info.quoteDepth);
    }
  };

  const emitBlock = (prefix: PrefixInfo, bodyLines: string[]) => {
    const cleaned = dedentBodyLines(bodyLines);
    const blankLine = prefix.quotePrefix ? prefix.quotePrefix.trimEnd() : '';
    if (target === 'editor') {
      out.push(`${prefix.fullPrefix}\`\`\`math`);
      for (const bodyLine of cleaned) {
        out.push(bodyLine.length > 0 ? `${prefix.fullPrefix}${bodyLine}` : blankLine);
      }
      out.push(`${prefix.fullPrefix}\`\`\``);
    } else {
      out.push(`${prefix.fullPrefix}$$`);
      for (const bodyLine of cleaned) {
        out.push(bodyLine.length > 0 ? `${prefix.fullPrefix}${bodyLine}` : blankLine);
      }
      out.push(`${prefix.fullPrefix}$$`);
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const info = parseLinePrefix(line);

    if (inFence) {
      if (info.quoteDepth < fenceQuoteDepth) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        fenceQuoteDepth = 0;
        // Re-evaluate current line outside fence
        continue;
      }
      const stripped = stripQuoteDepth(line, fenceQuoteDepth);
      const afterQuoteTrimmed = stripped.matched ? stripped.rest.replace(/^[ \t]*/, '') : '';
      if (stripped.matched && isFenceCloser(afterQuoteTrimmed, fenceChar, fenceLen)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        fenceQuoteDepth = 0;
      }
      out.push(line);
      i += 1;
      continue;
    }

    const canStartBlock = info.indentWidth <= 3 || inListAtQuoteDepth.has(info.quoteDepth);

    if (canStartBlock) {
      const fence = matchFenceOpener(info.rest);
      if (fence) {
        inFence = true;
        fenceChar = fence.char;
        fenceLen = fence.len;
        fenceQuoteDepth = info.quoteDepth;
        out.push(line);
        i += 1;
        continue;
      }

      if (info.rest.startsWith('$$')) {
        const rest = info.rest.slice(2);
        const restTrimmed = rest.trim();

        // Case 1: Standalone single-line `$$formula$$`
        if (restTrimmed.length > 0) {
          const closing = endsWithUnescapedDoubleDollar(rest);
          if (closing.matched) {
            const inner = closing.before.trim();
            if (inner.length > 0 && findUnescapedDoubleDollar(inner) === -1) {
              emitBlock(info, [inner]);
              i += 1;
              continue;
            }
          } else if (findUnescapedDoubleDollar(rest) === -1) {
            // Case 3: Multi-line display math starting with content on opening `$$` line
            let end = -1;
            let endBefore = '';
            const collected: string[] = [rest.trimStart()];
            for (let j = i + 1; j < lines.length; j += 1) {
              const innerStrip = stripQuoteDepth(lines[j], info.quoteDepth);
              if (!innerStrip.matched) break;
              const innerLine = innerStrip.rest;
              const innerTrimmed = innerLine.trim();
              if (innerTrimmed === '') break;
              const innerInfo = parseLinePrefix(innerLine);
              if ((innerInfo.indentWidth <= 3 || inListAtQuoteDepth.has(info.quoteDepth)) && matchFenceOpener(innerInfo.rest)) {
                break;
              }
              if (/^[ \t]*\$\$[ \t]*$/.test(innerLine)) {
                end = j;
                endBefore = '';
                break;
              }
              const endCheck = endsWithUnescapedDoubleDollar(innerLine);
              if (endCheck.matched) {
                end = j;
                endBefore = endCheck.before;
                break;
              }
              collected.push(innerLine);
            }
            if (end !== -1) {
              if (endBefore.trim().length > 0) collected.push(endBefore.trimEnd());
              emitBlock(info, collected);
              i = end + 1;
              continue;
            }
          }
        } else {
          // Case 2: Multi-line display math with standalone `$$` opener
          let end = -1;
          let endBefore = '';
          const collected: string[] = [];
          for (let j = i + 1; j < lines.length; j += 1) {
            const innerStrip = stripQuoteDepth(lines[j], info.quoteDepth);
            if (!innerStrip.matched) break;
            const innerLine = innerStrip.rest;
            const innerInfo = parseLinePrefix(innerLine);
            if ((innerInfo.indentWidth <= 3 || inListAtQuoteDepth.has(info.quoteDepth)) && matchFenceOpener(innerInfo.rest)) {
              break;
            }
            if (/^[ \t]*\$\$[ \t]*$/.test(innerLine)) {
              end = j;
              endBefore = '';
              break;
            }
            const endCheck = endsWithUnescapedDoubleDollar(innerLine);
            if (endCheck.matched) {
              end = j;
              endBefore = endCheck.before;
              break;
            }
            collected.push(innerLine);
          }
          if (end !== -1) {
            if (endBefore.trim().length > 0) collected.push(endBefore.trimEnd());
            emitBlock(info, collected);
            i = end + 1;
            continue;
          }
        }
      }
    }

    updateListContext(info);
    out.push(line);
    i += 1;
  }

  return out.join('\n');
}

export function normalizeDisplayMathForEditor(markdown: string): string {
  return normalizeDisplayMath(markdown, 'editor');
}

export function normalizeDisplayMathForReader(markdown: string): string {
  return normalizeDisplayMath(markdown, 'reader');
}

export function restoreDisplayMathFromEditor(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inOuterFence = false;
  let outerFenceChar = '';
  let outerFenceLen = 0;
  let outerFenceQuoteDepth = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const info = parseLinePrefix(line);

    if (inOuterFence) {
      if (info.quoteDepth < outerFenceQuoteDepth) {
        inOuterFence = false;
        outerFenceChar = '';
        outerFenceLen = 0;
        outerFenceQuoteDepth = 0;
        continue;
      }
      const stripped = stripQuoteDepth(line, outerFenceQuoteDepth);
      const afterQuoteTrimmed = stripped.matched ? stripped.rest.replace(/^[ \t]*/, '') : '';
      if (stripped.matched && isFenceCloser(afterQuoteTrimmed, outerFenceChar, outerFenceLen)) {
        inOuterFence = false;
        outerFenceChar = '';
        outerFenceLen = 0;
        outerFenceQuoteDepth = 0;
      }
      out.push(line);
      i += 1;
      continue;
    }

    const fence = matchFenceOpener(info.rest);
    if (fence) {
      if (MATH_FENCE_INFO_RE.test(fence.info)) {
        let closeIdx = -1;
        const bodyLines: string[] = [];
        for (let j = i + 1; j < lines.length; j += 1) {
          const stripped = stripQuoteDepth(lines[j], info.quoteDepth);
          if (!stripped.matched) break;
          const afterQuoteTrimmed = stripped.rest.replace(/^[ \t]*/, '');
          if (isFenceCloser(afterQuoteTrimmed, fence.char, fence.len)) {
            closeIdx = j;
            break;
          }
          bodyLines.push(stripped.rest);
        }

        if (closeIdx !== -1) {
          const cleaned = dedentBodyLines(bodyLines);
          const blankLine = info.quotePrefix ? info.quotePrefix.trimEnd() : '';
          out.push(`${info.fullPrefix}$$`);
          if (cleaned.length === 0) {
            out.push(blankLine);
          } else {
            for (const bodyLine of cleaned) {
              out.push(bodyLine.length > 0 ? `${info.fullPrefix}${bodyLine}` : blankLine);
            }
          }
          out.push(`${info.fullPrefix}$$`);
          i = closeIdx + 1;
          continue;
        }
      }

      inOuterFence = true;
      outerFenceChar = fence.char;
      outerFenceLen = fence.len;
      outerFenceQuoteDepth = info.quoteDepth;
      out.push(line);
      i += 1;
      continue;
    }

    out.push(line);
    i += 1;
  }

  return out.join('\n');
}

/**
 * Locate the first unescaped `$` in `src` (for marked inline tokenizer `start`).
 */
export function findInlineMathStart(src: string): number {
  let idx = src.indexOf('$');
  while (idx !== -1) {
    if (!isEscapedAt(src, idx)) return idx;
    idx = src.indexOf('$', idx + 1);
  }
  return -1;
}

/**
 * Match an inline math expression starting at index 0 of `src`:
 * - Inline double-dollar: `$$formula$$`
 * - Inline single-dollar: `$formula$` (excluding `$100` currency and spaces next to delimiters)
 */
export function matchInlineMathAtStart(src: string): InlineMathMatch | null {
  if (!src.startsWith('$')) return null;

  // Double-dollar inline math: `$$...$$`
  if (src.startsWith('$$')) {
    if (src.length < 5 || src[2] === '$') return null;
    for (let k = 2; k < src.length; k += 1) {
      const ch = src[k];
      if (ch === '\n' || ch === '\r') return null;
      if (ch === '\\') {
        k += 1;
        continue;
      }
      if (ch === '$' && src[k + 1] === '$') {
        const inner = src.slice(2, k);
        if (inner.trim().length === 0) return null;
        return {
          raw: src.slice(0, k + 2),
          latex: inner.trim(),
          doubleDollar: true,
        };
      }
    }
    return null;
  }

  // Single-dollar inline math: `$...$`
  if (src.length < 3) return null;
  if (/\s/.test(src[1]) || src[1] === '$') return null;

  for (let k = 1; k < src.length; k += 1) {
    const ch = src[k];
    if (ch === '\n' || ch === '\r') return null;
    if (ch === '\\') {
      k += 1;
      continue;
    }
    if (ch === '$') {
      if (src[k + 1] === '$') return null;
      if (k === 1) return null;
      if (/\s/.test(src[k - 1])) return null;
      if (/\d/.test(src[k + 1] ?? '')) return null;
      const inner = src.slice(1, k);
      if (inner.trim().length === 0) return null;
      return {
        raw: src.slice(0, k + 1),
        latex: inner,
        doubleDollar: false,
      };
    }
  }

  return null;
}

/**
 * Match an inline math expression ending at the end of `text` (used by TipTap
 * input rules when the user finishes typing the closing `$` or `$$`).
 */
export function matchInlineMathAtEnd(text: string): InlineMathEndMatch | null {
  if (!text.endsWith('$')) return null;

  // Case 1: Ends with unescaped `$$`
  if (text.endsWith('$$') && !isEscapedAt(text, text.length - 2)) {
    for (let start = text.length - 5; start >= 0; start -= 1) {
      if (text[start] === '\n' || text[start] === '\r') break;
      if (text[start] === '$' && text[start + 1] === '$' && !isEscapedAt(text, start)) {
        if (start > 0 && text[start - 1] === '$') continue;
        const matched = matchInlineMathAtStart(text.slice(start));
        if (matched && matched.doubleDollar && start + matched.raw.length === text.length) {
          return { ...matched, start };
        }
      }
    }
    return null;
  }

  // Case 2: Ends with a single unescaped `$`
  const closeIdx = text.length - 1;
  if (isEscapedAt(text, closeIdx)) return null;
  if (closeIdx > 0 && text[closeIdx - 1] === '$') return null;

  for (let start = closeIdx - 2; start >= 0; start -= 1) {
    if (text[start] === '\n' || text[start] === '\r') break;
    if (text[start] === '$' && !isEscapedAt(text, start)) {
      if (start > 0 && text[start - 1] === '$') continue;
      if (text[start + 1] === '$') continue;
      const matched = matchInlineMathAtStart(text.slice(start));
      if (matched && !matched.doubleDollar && start + matched.raw.length === text.length) {
        return { ...matched, start };
      }
    }
  }

  return null;
}

/**
 * Check whether plain text contains at least one valid display or inline LaTeX
 * math expression (used to trigger Markdown parsing on paste).
 */
export function containsMathSyntax(text: string): boolean {
  if (!text.includes('$')) return false;
  if (normalizeDisplayMathForEditor(text) !== text.replace(/\r\n/g, '\n')) return true;

  let offset = 0;
  while (offset < text.length) {
    const rel = findInlineMathStart(text.slice(offset));
    if (rel === -1) return false;
    const pos = offset + rel;
    if (matchInlineMathAtStart(text.slice(pos))) return true;
    offset = pos + 1;
  }
  return false;
}
