export type SplitFrontmatterResult = {
  frontmatterRaw: string;
  body: string;
  eol: '\n' | '\r\n';
};

const FRONTMATTER_RE = /^(\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$))/;
const MAX_FRONTMATTER = 16_000;

/**
 * Split a YAML frontmatter block off the top of a Markdown document.
 * Line endings are normalized to `\n` in both halves; the original style is
 * returned as `eol` so callers can restore it when writing the file back.
 */
export function splitFrontmatter(text: string): SplitFrontmatterResult {
  const eol: '\n' | '\r\n' = text.includes('\r\n') ? '\r\n' : '\n';
  const normalized = eol === '\r\n' ? text.replace(/\r\n/g, '\n') : text;
  const match = normalized.match(FRONTMATTER_RE);
  if (!match || match[1].length > MAX_FRONTMATTER) {
    return { frontmatterRaw: '', body: normalized, eol };
  }
  return {
    frontmatterRaw: match[1],
    body: normalized.slice(match[1].length),
    eol,
  };
}
