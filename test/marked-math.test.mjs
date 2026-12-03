import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Marked } = require('../src/marked.min.js');
const MarkedCjk = require('../src/app/marked-cjk.js');
const MarkedMath = require('../src/app/marked-math.js');
const Seg = require('../src/app/markdown-segments.js');
const katex = require('../src/katex/katex.min.js');

const stock = new Marked();
const math = MarkedMath.install(new Marked(), katex);
const render = (s) => math.parse(s).trim();

const USER_SAMPLE = '$$ \\text{若空是独立实法，则空本身即为一种色（成为可执取的对象）} $$';

describe('block math', () => {
  it('renders the reported $$ … $$ line as a display formula', () => {
    const html = render(USER_SAMPLE);
    assert.match(html, /^<p class="md-math"><span class="katex-display">/);
    assert.ok(html.includes('若空是独立实法'));
    assert.ok(!html.includes('\\text'));
  });

  it('uses output html: no hidden MathML twin', () => {
    assert.ok(!render('$$x^2$$').includes('katex-mathml'));
    assert.ok(!render('$$x^2$$').includes('<math'));
  });

  it('renders multi-line $$ blocks and \\[ \\] blocks between paragraphs', () => {
    const html = render('before\n$$\na=b\n$$\nafter');
    assert.match(html, /<p>before<\/p>\s*<p class="md-math">.*<\/p>\s*<p>after<\/p>/s);
    assert.match(render('\\[x^2\\]'), /^<p class="md-math">/);
  });

  it('does not cross a blank line (stray $$ stays text)', () => {
    const html = render('$$ open\n\nlater $$');
    assert.ok(!html.includes('katex'));
    assert.ok(html.includes('$$ open'));
  });

  it('does not merge several formulas on a line into one block', () => {
    const types = (s) => math.lexer(s).filter((t) => t.type !== 'space').map((t) => t.type);
    for (const s of ['$$a$$ and $$b$$', '\\[a\\] and \\[b\\]', '$$ $$ and $$x$$']) {
      assert.ok(!types(s).includes('blockMath'), s);
    }
    for (const s of ['$$a$$ and $$b$$', '$$a$$, then\n$$b$$', '\\[a\\] and \\[b\\]', '$$ $$ and $$x$$']) {
      assert.ok(!render(s).includes('katex-error'), s);
      assert.ok(!render(s).includes('var(--rose)'), s);
    }
    // The trailing line is a genuine block; only it becomes one, with its own source.
    const blocks = math.lexer('$$a$$, then\n$$b$$').filter((t) => t.type === 'blockMath');
    assert.deepEqual(blocks.map((t) => t.text), ['b']);
    assert.equal((render('$$a$$ and $$b$$').match(/class="katex-display"/g) ?? []).length, 2);
    assert.equal((render('\\[a\\] and \\[b\\]').match(/class="katex-display"/g) ?? []).length, 2);
    assert.equal((render('$$a$$, then\n$$b$$').match(/class="katex-display"/g) ?? []).length, 2);
  });

  it('still takes a full-line block that is followed by more text on later lines', () => {
    assert.deepEqual(
      math.lexer('$$a$$\nnext $$b$$').filter((t) => t.type !== 'space').map((t) => t.type),
      ['blockMath', 'paragraph'],
    );
  });

  it('leaves an unclosed $$ as text while streaming', () => {
    const html = render('$$ \\frac{a}{b}');
    assert.ok(!html.includes('katex'));
    assert.ok(html.includes('\\frac{a}{b}'));
  });

  it('does not turn indented code into math', () => {
    assert.equal(render('    $$x$$'), '<pre><code>$$x$$\n</code></pre>');
  });

  it('keeps fenced code untouched', () => {
    assert.equal(render('```\n$$x$$\n```'), stock.parse('```\n$$x$$\n```').trim());
  });
});

describe('inline math', () => {
  it('renders \\( \\) and $ $ inline (not display)', () => {
    for (const s of ['a \\(x^2\\) b', 'a $x^2$ b']) {
      const html = render(s);
      assert.ok(html.includes('class="katex"'), s);
      assert.ok(!html.includes('katex-display'), s);
    }
  });

  it('renders display math written mid-sentence', () => {
    const html = render('公式如下：$$x^2$$ 好');
    assert.match(html, /^<p>公式如下：<span class="katex-display">/);
    assert.ok(html.endsWith(' 好</p>'));
  });

  it('renders display math inside a tight list item', () => {
    const html = render('- a $$x$$ b\n- c \\(y\\)');
    assert.equal((html.match(/class="katex-display"/g) ?? []).length, 1);
    assert.equal((html.match(/class="katex"/g) ?? []).length, 2);
    assert.ok(!html.includes('$$'));
  });

  it('does not split a paragraph at $$ inside a code span', () => {
    assert.equal(render('code `$$x$$` end'), '<p>code <code>$$x$$</code> end</p>');
  });

  it('does not treat currency as math', () => {
    assert.equal(render('价格 $5 和 $10'), stock.parse('价格 $5 和 $10').trim());
    assert.equal(render('$5 to $x'), stock.parse('$5 to $x').trim());
  });

  it('rejects whitespace padding and a digit right after the closer', () => {
    assert.ok(!render('a $ x $ b').includes('katex'));
    assert.ok(!render('a $x$5 b').includes('katex'));
    assert.ok(render('a $x$. b').includes('class="katex"'));
  });

  it('allows an escaped dollar inside $ $', () => {
    const html = render('$\\$5$');
    assert.ok(html.includes('class="katex"'));
    assert.ok(html.includes('5'));
  });

  it('never spans a blank line', () => {
    assert.ok(!render('$a\n\nb$').includes('katex'));
  });
});

describe('matchDollar', () => {
  it('returns raw and TeX body, or null', () => {
    assert.deepEqual(MarkedMath.matchDollar('$a+b$ rest'), { raw: '$a+b$', text: 'a+b' });
    assert.equal(MarkedMath.matchDollar('$ a$'), null);
    assert.equal(MarkedMath.matchDollar('$$a$'), null);
    assert.equal(MarkedMath.matchDollar('plain'), null);
  });
});

describe('options and fallback', () => {
  it('bounds \\rule with maxSize', () => {
    const html = render('$$\\rule{10000em}{10000em}$$');
    const sizes = [...html.matchAll(/(?:width|height):\s*([\d.]+)em/g)].map((m) => Number(m[1]));
    assert.ok(sizes.length > 0);
    assert.ok(sizes.every((n) => n <= MarkedMath.KATEX_OPTIONS.maxSize + 1), sizes.join(','));
  });

  it('renders invalid LaTeX in the theme error colour without throwing', () => {
    const html = render('$$\\notacommand{x}$$');
    assert.ok(html.includes('var(--rose)'));
  });

  it('falls back to escaped source when katex is null', () => {
    const m = MarkedMath.install(new Marked(), null);
    assert.equal(
      m.parse('a $x<y$ b').trim(),
      '<p>a <span class="md-math-fallback">x&lt;y</span> b</p>',
    );
    assert.equal(
      m.parse('$$a & b$$').trim(),
      '<p class="md-math"><span class="md-math-fallback">a &amp; b</span></p>',
    );
  });

  it('falls back when katex throws', () => {
    const boom = { renderToString() { throw new Error('boom'); } };
    const m = MarkedMath.install(new Marked(), boom);
    assert.equal(m.parse('$x$').trim(), '<p><span class="md-math-fallback">x</span></p>');
  });

  it('uses the global katex at render time when none is injected', () => {
    // Same instance before and after: a cached fallback must not outlive a late katex.
    const m = MarkedMath.install(new Marked());
    assert.ok(m.parse('$x$').includes('md-math-fallback'));
    globalThis.katex = katex;
    try {
      assert.ok(m.parse('$x$').includes('class="katex"'));
      assert.ok(!m.parse('$x$').includes('md-math-fallback'));
    } finally {
      delete globalThis.katex;
    }
  });

  it('install is idempotent per instance', () => {
    const m = new Marked();
    MarkedMath.install(m, katex);
    MarkedMath.install(m, katex);
    assert.equal((m.parse('$x$').match(/class="katex"/g) ?? []).length, 1);
  });

  it('caches by (display, tex) with identical output', () => {
    let calls = 0;
    const counting = { renderToString: (t, o) => { calls++; return katex.renderToString(t, o); } };
    const m = MarkedMath.install(new Marked(), counting);
    const a = m.parse('$x$ $x$ $$x$$');
    const b = m.parse('$x$ $x$ $$x$$');
    assert.equal(a, b);
    assert.equal(calls, 2); // one inline + one display
  });

  it('leaves text without math identical to stock marked', () => {
    const md = '# T\n\n- a\n- b\n\n`code` **bold** and a price of $5.\n\n```js\nlet a = "$$";\n```';
    assert.equal(render(md), stock.parse(md).trim());
  });
});

describe('lexer / parser path', () => {
  it('round-trips tokens through marked.parser (mermaid segments, plan blocks)', () => {
    const md = 'intro\n\n$$x^2$$\n\n```mermaid\nA-->B\n```\n\nafter \\(y\\)';
    const segs = Seg.split(md, math, { streaming: false });
    const html = segs.filter((s) => s.type === 'md').map((s) => s.html).join('');
    assert.ok(segs.some((s) => s.type === 'mermaid'));
    assert.match(html, /<p class="md-math">/);
    assert.ok(html.includes('class="katex"'));
  });

  it('renders one token at a time like segmentPlan', () => {
    const tokens = math.lexer('$$x$$\n\ntext $y$');
    const types = tokens.filter((t) => t.type !== 'space').map((t) => t.type);
    assert.deepEqual(types, ['blockMath', 'paragraph']);
    assert.match(math.parser([tokens[0]]), /katex-display/);
  });

  it('exposes TeX source on tokens', () => {
    const [block] = math.lexer('$$ a & b $$');
    assert.equal(block.type, 'blockMath');
    assert.equal(block.text, 'a & b');
    const para = math.lexer('x $a<b$ y')[0];
    const inline = para.tokens.find((t) => t.type === 'inlineMath');
    assert.equal(inline.text, 'a<b');
    assert.equal(inline.display, false);
  });
});

describe('with marked-cjk', () => {
  const both = MarkedMath.install(MarkedCjk.install(new Marked()), katex);

  it('renders math next to CJK emphasis', () => {
    const html = both.parse('**粗体 $x_1 * y$ 后**').trim();
    assert.match(html, /^<p><strong>粗体 <span class="katex">/);
    assert.ok(html.endsWith(' 后</strong></p>'));
  });

  it('known limit: ** inside a formula is taken by emphasis', () => {
    // marked does not mask extension tokens from emStrong; documented in MANUAL.md.
    const html = both.parse('**bold $a**b$ end**').trim();
    assert.ok(!html.includes('class="katex"'));
  });
});
