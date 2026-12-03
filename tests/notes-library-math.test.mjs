import assert from 'node:assert/strict';
import test from 'node:test';
import {
  containsMathSyntax,
  findInlineMathStart,
  matchInlineMathAtEnd,
  matchInlineMathAtStart,
  normalizeDisplayMathForEditor,
  normalizeDisplayMathForReader,
  restoreDisplayMathFromEditor,
} from '../src/notes-library-ui/math-markdown.ts';

test('normalizeDisplayMathForEditor handles single-line, multi-line, blank-padded, and fenced code exclusions', () => {
  const input = [
    '# 采样定理',
    '',
    '$$f_s \\ge 2 \\times f_{\\max}$$',
    '',
    '$$',
    '',
    'E = mc^2',
    '',
    '$$',
    '',
    '$$a^2 + b^2',
    '= c^2$$',
    '',
    '```markdown',
    '$$not_a_math_block$$',
    '```',
    '',
    '行内并列 $$a$$ 和 $$b$$ 保持原样',
  ].join('\n');

  const normalized = normalizeDisplayMathForEditor(input);
  assert.equal(
    normalized,
    [
      '# 采样定理',
      '',
      '```math',
      'f_s \\ge 2 \\times f_{\\max}',
      '```',
      '',
      '```math',
      'E = mc^2',
      '```',
      '',
      '```math',
      'a^2 + b^2',
      '= c^2',
      '```',
      '',
      '```markdown',
      '$$not_a_math_block$$',
      '```',
      '',
      '行内并列 $$a$$ 和 $$b$$ 保持原样',
    ].join('\n'),
  );

  const restored = restoreDisplayMathFromEditor(normalized);
  assert.ok(restored.includes('$$\nf_s \\ge 2 \\times f_{\\max}\n$$'));
  assert.ok(restored.includes('$$\nE = mc^2\n$$'));
  assert.ok(restored.includes('$$\na^2 + b^2\n= c^2\n$$'));
  assert.ok(restored.includes('```markdown\n$$not_a_math_block$$\n```'));
});

test('normalizeDisplayMathForReader promotes standalone single-line $$...$$ to display math block', () => {
  const input = '正文\n\n$$f_s \\ge 2 \\times f_{\\max}$$\n\n行内 $x^2$ 继续';
  const normalized = normalizeDisplayMathForReader(input);
  assert.equal(
    normalized,
    '正文\n\n$$\nf_s \\ge 2 \\times f_{\\max}\n$$\n\n行内 $x^2$ 继续',
  );
});

test('matchInlineMathAtStart parses $...$ and $$...$$ while rejecting currency and escaped dollars', () => {
  assert.deepEqual(matchInlineMathAtStart('$f_s \\ge 2 \\times f_{\\max}$'), {
    raw: '$f_s \\ge 2 \\times f_{\\max}$',
    latex: 'f_s \\ge 2 \\times f_{\\max}',
    doubleDollar: false,
  });

  assert.deepEqual(matchInlineMathAtStart('$$f_s \\ge 2 \\times f_{\\max}$$'), {
    raw: '$$f_s \\ge 2 \\times f_{\\max}$$',
    latex: 'f_s \\ge 2 \\times f_{\\max}',
    doubleDollar: true,
  });

  assert.deepEqual(matchInlineMathAtStart('$x$'), {
    raw: '$x$',
    latex: 'x',
    doubleDollar: false,
  });

  // Escaped dollar inside math
  assert.deepEqual(matchInlineMathAtStart('$a \\$ b$'), {
    raw: '$a \\$ b$',
    latex: 'a \\$ b',
    doubleDollar: false,
  });

  // Currency / spaces near delimiters must NOT match
  assert.equal(matchInlineMathAtStart('$5 and $10'), null);
  assert.equal(matchInlineMathAtStart('$5,$10'), null);
  assert.equal(matchInlineMathAtStart('$ spaced $'), null);
  assert.equal(matchInlineMathAtStart('$$   $$'), null);
  assert.equal(matchInlineMathAtStart('$$$$'), null);

  // Escaped start delimiter skipped by findInlineMathStart
  assert.equal(findInlineMathStart('价格 \\$100 和 $x^2$'), 11);
});

test('matchInlineMathAtEnd does not fire prematurely while typing $$...$$', () => {
  // Typing first closing `$` of `$$f_s$$` must NOT trigger single-dollar math
  assert.equal(matchInlineMathAtEnd('$$f_s \\ge 2 \\times f_{\\max}$'), null);

  // Typing second closing `$` triggers double-dollar math
  assert.deepEqual(matchInlineMathAtEnd('$$f_s \\ge 2 \\times f_{\\max}$$'), {
    start: 0,
    raw: '$$f_s \\ge 2 \\times f_{\\max}$$',
    latex: 'f_s \\ge 2 \\times f_{\\max}',
    doubleDollar: true,
  });

  // Mid-sentence single-dollar math
  const mid = matchInlineMathAtEnd('采样频率满足 $f_s \\ge 2 f_{\\max}$');
  assert.deepEqual(mid, {
    start: 7,
    raw: '$f_s \\ge 2 f_{\\max}$',
    latex: 'f_s \\ge 2 f_{\\max}',
    doubleDollar: false,
  });

  // Currency at end of sentence
  assert.equal(matchInlineMathAtEnd('预算 $100 到 $200'), null);
});

test('containsMathSyntax accurately distinguishes math snippets from currency/plain text', () => {
  assert.equal(containsMathSyntax('$$f_s \\ge 2 \\times f_{\\max}$$'), true);
  assert.equal(containsMathSyntax('$$\nf_s \\ge 2 \\times f_{\\max}\n$$'), true);
  assert.equal(containsMathSyntax('当 $f_s \\ge 2 f_{\\max}$ 时无混叠'), true);
  assert.equal(containsMathSyntax('价格是 $100 到 $200 美元'), false);
  assert.equal(containsMathSyntax('普通中文段落'), false);
});

test('TipTap MarkdownManager parses and round-trips inline and display LaTeX math losslessly', async (t) => {
  let Node;
  let StarterKit;
  let MarkdownManager;
  try {
    ({ Node } = await import('@tiptap/core'));
    ({ default: StarterKit } = await import('@tiptap/starter-kit'));
    ({ MarkdownManager } = await import('@tiptap/markdown'));
  } catch {
    t.skip('TipTap devDependencies not installed in zero-dependency CI environment');
    return;
  }

  const InlineMathTestNode = Node.create({
    name: 'inlineMath',
    group: 'inline',
    inline: true,
    atom: true,
    addAttributes() {
      return {
        latex: { default: '' },
        doubleDollar: { default: false },
      };
    },
    markdownTokenName: 'inlineMath',
    markdownTokenizer: {
      name: 'inlineMath',
      level: 'inline',
      start(src) {
        return findInlineMathStart(src);
      },
      tokenize(src) {
        const matched = matchInlineMathAtStart(src);
        if (!matched) return undefined;
        return {
          type: 'inlineMath',
          raw: matched.raw,
          latex: matched.latex,
          doubleDollar: matched.doubleDollar,
        };
      },
    },
    parseMarkdown(token) {
      return {
        type: 'inlineMath',
        attrs: {
          latex: String(token.latex ?? ''),
          doubleDollar: Boolean(token.doubleDollar),
        },
      };
    },
    renderMarkdown(node) {
      const latex = String(node.attrs?.latex ?? '');
      return node.attrs?.doubleDollar ? `$$${latex}$$` : `$${latex}$`;
    },
  });

  const manager = new MarkdownManager({
    extensions: [StarterKit, InlineMathTestNode],
  });

  const source = [
    '根据奈奎斯特采样定理，采样频率需满足 $f_s \\ge 2 \\times f_{\\max}$：',
    '',
    '$$f_s \\ge 2 \\times f_{\\max}$$',
    '',
    '行内双美元公式 $$E = mc^2$$ 也能渲染。',
  ].join('\n');

  const normalized = normalizeDisplayMathForEditor(source);
  const doc = manager.parse(normalized);

  // Paragraph 1 has inlineMath node
  const p1 = doc.content[0];
  assert.equal(p1.type, 'paragraph');
  assert.ok(p1.content.some((n) => n.type === 'inlineMath' && n.attrs.latex === 'f_s \\ge 2 \\times f_{\\max}' && !n.attrs.doubleDollar));

  // Block 2 is a math codeBlock
  const block2 = doc.content[1];
  assert.equal(block2.type, 'codeBlock');
  assert.equal(block2.attrs.language, 'math');
  assert.equal(block2.content[0].text, 'f_s \\ge 2 \\times f_{\\max}');

  // Paragraph 3 has inline double-dollar math node
  const p3 = doc.content[2];
  assert.equal(p3.type, 'paragraph');
  assert.ok(p3.content.some((n) => n.type === 'inlineMath' && n.attrs.latex === 'E = mc^2' && n.attrs.doubleDollar));

  // Round-trip back to Markdown
  const serialized = restoreDisplayMathFromEditor(manager.serialize(doc));
  assert.ok(serialized.includes('$f_s \\ge 2 \\times f_{\\max}$'));
  assert.ok(serialized.includes('$$\nf_s \\ge 2 \\times f_{\\max}\n$$'));
  assert.ok(serialized.includes('$$E = mc^2$$'));
});
