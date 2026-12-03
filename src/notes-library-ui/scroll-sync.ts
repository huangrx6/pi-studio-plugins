export type ScrollSyncAnchor = {
  editor: number;
  preview: number;
};

/**
 * Extract 0-based source line indices (relative to the full document, including
 * any YAML frontmatter) for every ATX heading (`#`..`######`) outside fenced
 * code blocks, in the exact order they appear in the rendered Markdown preview.
 */
export function extractMarkdownHeadingLines(markdown: string): number[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let startLine = 0;
  if (lines[0] === '---') {
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i] === '---' || lines[i] === '...') {
        startLine = i + 1;
        break;
      }
    }
  }
  const result: number[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = startLine; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*(?:`{3,}|~{3,})\s*$/.test(line)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }
    if (inFence) continue;
    if (/^\s{0,3}#{1,6}[ \t]+\S/.test(line)) {
      result.push(i);
    }
  }
  return result;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Build monotonically non-decreasing piecewise-linear anchor pairs linking
 * editor scroll positions to preview scroll positions. Falls back smoothly to
 * proportional [0 -> max] mapping when headings are absent or mismatched.
 */
export function buildScrollSyncAnchors(input: {
  editorMaxScroll: number;
  previewMaxScroll: number;
  editorScrollHeight: number;
  editorPaddingTop?: number;
  editorLineCount: number;
  headingLines: number[];
  previewHeadingOffsets: number[];
}): ScrollSyncAnchor[] {
  const editorMax = Math.max(0, input.editorMaxScroll);
  const previewMax = Math.max(0, input.previewMaxScroll);
  const anchors: ScrollSyncAnchor[] = [{ editor: 0, preview: 0 }];
  if (editorMax <= 0 || previewMax <= 0) {
    anchors.push({ editor: editorMax, preview: previewMax });
    return anchors;
  }

  const totalLines = Math.max(1, input.editorLineCount);
  const paddingTop = Math.max(0, input.editorPaddingTop ?? 0);
  const contentHeight = Math.max(1, input.editorScrollHeight - paddingTop * 2);
  const pairCount = Math.min(input.headingLines.length, input.previewHeadingOffsets.length);

  let prevEditor = 0;
  let prevPreview = 0;
  for (let i = 0; i < pairCount; i += 1) {
    const lineRatio = clamp(input.headingLines[i] / totalLines, 0, 1);
    const editorY = clamp(paddingTop + lineRatio * contentHeight - 16, 0, editorMax);
    const previewY = clamp(input.previewHeadingOffsets[i] - 16, 0, previewMax);
    if (editorY > prevEditor + 2 && previewY > prevPreview + 2) {
      anchors.push({ editor: editorY, preview: previewY });
      prevEditor = editorY;
      prevPreview = previewY;
    }
  }

  const last = anchors[anchors.length - 1];
  if (last.editor < editorMax || last.preview < previewMax) {
    anchors.push({ editor: editorMax, preview: previewMax });
  }
  return anchors;
}

/**
 * Interpolate target scroll position along monotonic anchor pairs.
 */
export function mapScrollPosition(
  sourceScrollTop: number,
  anchors: ScrollSyncAnchor[],
  direction: 'editorToPreview' | 'previewToEditor',
): number {
  if (anchors.length < 2) return 0;
  const fromKey = direction === 'editorToPreview' ? 'editor' : 'preview';
  const toKey = direction === 'editorToPreview' ? 'preview' : 'editor';

  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (sourceScrollTop <= first[fromKey]) return first[toKey];
  if (sourceScrollTop >= last[fromKey]) return last[toKey];

  for (let i = 0; i < anchors.length - 1; i += 1) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const fromA = a[fromKey];
    const fromB = b[fromKey];
    if (sourceScrollTop <= fromB) {
      const span = fromB - fromA;
      if (span <= 0) return b[toKey];
      const t = (sourceScrollTop - fromA) / span;
      return a[toKey] + t * (b[toKey] - a[toKey]);
    }
  }
  return last[toKey];
}
