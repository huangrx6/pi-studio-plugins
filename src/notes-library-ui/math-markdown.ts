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

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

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
 * Normalize standalone display-math blocks (outside code fences):
 * - Single-line: `$$f_s \ge 2 \times f_{\max}$$`
 * - Multi-line with standalone delimiters: `$$\n...\n$$` (even with blank lines inside)
 * - Multi-line with content on opening/closing delimiter lines: `$$a +\nb$$`
 *
 * When `target === 'editor'`, emits fenced ```` ```math ```` blocks for TipTap.
 * When `target === 'reader'`, emits canonical multi-line `$$\n...\n$$` blocks so
 * `remark-math` renders standalone single-line `$$...$$` as centered display math.
 */
function normalizeDisplayMath(markdown: string, target: 'editor' | 'reader'): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const emitBlock = (indent: string, bodyLines: string[]) => {
    const cleaned = trimBlankOuterLines(bodyLines);
    if (target === 'editor') {
      out.push(`${indent}\`\`\`math`);
      for (const bodyLine of cleaned) out.push(bodyLine);
      out.push(`${indent}\`\`\``);
    } else {
      out.push(`${indent}$$`);
      for (const bodyLine of cleaned) out.push(bodyLine);
      out.push(`${indent}$$`);
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (
        marker[0] === fenceChar
        && marker.length >= fenceLen
        && new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`).test(line)
      ) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      out.push(line);
      i += 1;
      continue;
    }

    if (!inFence) {
      const openMatch = /^([ \t]{0,3})\$\$(.*)$/.exec(line);
      if (openMatch) {
        const indent = openMatch[1];
        const rest = openMatch[2];
        const restTrimmed = rest.trim();

        // Case 1: Standalone single-line `$$formula$$`
        if (restTrimmed.length > 0) {
          const closing = endsWithUnescapedDoubleDollar(rest);
          if (closing.matched) {
            const inner = closing.before.trim();
            if (inner.length > 0 && findUnescapedDoubleDollar(inner) === -1) {
              emitBlock(indent, [inner]);
              i += 1;
              continue;
            }
          } else if (findUnescapedDoubleDollar(rest) === -1) {
            // Case 3: Multi-line display math starting with content on opening `$$` line
            let end = -1;
            let endBefore = '';
            for (let j = i + 1; j < lines.length; j += 1) {
              if (lines[j].trim() === '' || FENCE_OPEN_RE.test(lines[j])) break;
              if (/^[ \t]{0,3}\$\$[ \t]*$/.test(lines[j])) {
                end = j;
                endBefore = '';
                break;
              }
              const endCheck = endsWithUnescapedDoubleDollar(lines[j]);
              if (endCheck.matched) {
                end = j;
                endBefore = endCheck.before;
                break;
              }
            }
            if (end !== -1) {
              const collected = [rest.trimStart(), ...lines.slice(i + 1, end)];
              if (endBefore.trim().length > 0) collected.push(endBefore.trimEnd());
              emitBlock(indent, collected);
              i = end + 1;
              continue;
            }
          }
        } else {
          // Case 2: Multi-line display math with standalone `$$` opener
          let end = -1;
          let endBefore = '';
          for (let j = i + 1; j < lines.length; j += 1) {
            if (FENCE_OPEN_RE.test(lines[j])) break;
            if (/^[ \t]{0,3}\$\$[ \t]*$/.test(lines[j])) {
              end = j;
              endBefore = '';
              break;
            }
            const endCheck = endsWithUnescapedDoubleDollar(lines[j]);
            if (endCheck.matched) {
              end = j;
              endBefore = endCheck.before;
              break;
            }
          }
          if (end !== -1) {
            const collected = [...lines.slice(i + 1, end)];
            if (endBefore.trim().length > 0) collected.push(endBefore.trimEnd());
            emitBlock(indent, collected);
            i = end + 1;
            continue;
          }
        }
      }
    }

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
  return markdown.replace(
    /^```(?:math|latex|katex)\n([\s\S]*?)^```$/gm,
    (_full, expr: string) => {
      const cleaned = expr.replace(/\n$/, '');
      return cleaned ? `$$\n${cleaned}\n$$` : '$$\n\n$$';
    },
  );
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
