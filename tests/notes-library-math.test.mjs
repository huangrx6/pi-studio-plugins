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

test('indented display math inside lists and blockquotes preserves prefix and never inverts following code blocks', async (t) => {
  const input = [
    '3. **铁律**：每一个切出来的音频块都必须绑定它在原始 `.opus` 录音中的真实绝对起点：',
    '',
    '   $$T_{\\text{原音绝对时间}} = T_{\\text{分段原音起点 (raw\\_start\\_ms)}} + T_{\\text{ASR段内相对时间}}$$',
    '',
    '```',
    '[实时会议开启] 硬件/App 建立 WebSocket 实时推流',
    '  |',
    '  ├──► 【快轨：实时流管线】',
    '```',
    '',
    '## 下一节',
  ].join('\n');

  const normalized = normalizeDisplayMathForEditor(input);
  assert.equal(
    normalized,
    [
      '3. **铁律**：每一个切出来的音频块都必须绑定它在原始 `.opus` 录音中的真实绝对起点：',
      '',
      '   ```math',
      '   T_{\\text{原音绝对时间}} = T_{\\text{分段原音起点 (raw\\_start\\_ms)}} + T_{\\text{ASR段内相对时间}}',
      '   ```',
      '',
      '```',
      '[实时会议开启] 硬件/App 建立 WebSocket 实时推流',
      '  |',
      '  ├──► 【快轨：实时流管线】',
      '```',
      '',
      '## 下一节',
    ].join('\n'),
  );

  // Also verify 4+ space nested lists, blockquotes, lazy unindented body, and indented code exclusions
  const complexInput = [
    '10. 第十条：',
    '',
    '    $$a + b = c$$',
    '',
    '- 外层',
    '  - 内层：',
    '    $$',
    '\\begin{aligned}',
    '  x &= 1 \\\\',
    '  y &= 2',
    '\\end{aligned}',
    '    $$',
    '',
    '> 引用内公式：',
    '> $$E = mc^2$$',
    '',
    '- 列表内代码块不应转换：',
    '  ```markdown',
    '  $$inside_list_fence$$',
    '  ```',
    '',
    '独立 4 空格缩进代码块不应转换：',
    '',
    '    $$indented_code_block$$',
  ].join('\n');

  const complexNorm = normalizeDisplayMathForEditor(complexInput);
  assert.ok(complexNorm.includes('    ```math\n    a + b = c\n    ```'));
  assert.ok(complexNorm.includes('    ```math\n    \\begin{aligned}\n      x &= 1 \\\\\n      y &= 2\n    \\end{aligned}\n    ```'));
  assert.ok(complexNorm.includes('> ```math\n> E = mc^2\n> ```'));
  assert.ok(complexNorm.includes('  ```markdown\n  $$inside_list_fence$$\n  ```'));
  assert.ok(complexNorm.includes('    $$indented_code_block$$'));

  // Reader normalization also keeps prefixes intact
  const readerNorm = normalizeDisplayMathForReader(complexInput);
  assert.ok(readerNorm.includes('    $$\n    a + b = c\n    $$'));
  assert.ok(readerNorm.includes('> $$\n> E = mc^2\n> $$'));

  // Outer fence protection in restoreDisplayMathFromEditor
  const nestedFence = '````markdown\n```math\nE = mc^2\n```\n````';
  assert.equal(restoreDisplayMathFromEditor(nestedFence), nestedFence);

  let StarterKit;
  let MarkdownManager;
  try {
    ({ default: StarterKit } = await import('@tiptap/starter-kit'));
    ({ MarkdownManager } = await import('@tiptap/markdown'));
  } catch {
    t.skip('TipTap devDependencies not installed in zero-dependency CI environment');
    return;
  }

  const manager = new MarkdownManager({ extensions: [StarterKit] });
  const doc = manager.parse(normalized);

  // List item 3 contains paragraph + non-empty math codeBlock
  assert.equal(doc.content[0].type, 'orderedList');
  const listItem = doc.content[0].content[0];
  assert.equal(listItem.content[1].type, 'codeBlock');
  assert.equal(listItem.content[1].attrs.language, 'math');
  assert.equal(
    listItem.content[1].content[0].text.trim(),
    'T_{\\text{原音绝对时间}} = T_{\\text{分段原音起点 (raw\\_start\\_ms)}} + T_{\\text{ASR段内相对时间}}',
  );

  // Following ASCII diagram stays a codeBlock (NOT leaked to paragraphs)
  assert.equal(doc.content[1].type, 'codeBlock');
  assert.ok(doc.content[1].content[0].text.includes('[实时会议开启]'));

  // Trailing heading stays a heading (NOT swallowed into an empty codeBlock)
  assert.equal(doc.content[2].type, 'heading');
  assert.equal(doc.content[2].content[0].text, '下一节');

  // Round-trip stability: indented math restores to $$ and never drifts leading spaces
  const roundTrip1 = restoreDisplayMathFromEditor(manager.serialize(doc));
  assert.ok(roundTrip1.includes('   $$\n   T_{\\text{原音绝对时间}}'));
  assert.ok(!roundTrip1.includes('```math'));
  const roundTrip2 = restoreDisplayMathFromEditor(manager.serialize(manager.parse(normalizeDisplayMathForEditor(roundTrip1))));
  assert.equal(roundTrip2, roundTrip1);
});
