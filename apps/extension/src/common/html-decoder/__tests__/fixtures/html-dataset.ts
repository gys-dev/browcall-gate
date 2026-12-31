import { Host } from '../../../interface';

export interface HtmlDatasetCase {
    id: string;
    category:
        | 'chatgpt-live'
        | 'chatgpt'
        | 'claude'
        | 'gemini'
        | 'perplexity'
        | 'tables'
        | 'code'
        | 'math'
        | 'json'
        | 'plain'
        | 'flexible-html';
    host?: Host;
    format: 'markdown' | 'plain' | 'json' | 'html';
    ignoreSelector?: string;
    html: string;
    mustContain?: string[];
    mustNotContain?: string[];
    exactJson?: unknown;
    minCitations?: number;
    description: string;
}

/**
 * Verbatim-shaped snippet captured from live connected ChatGPT tab 1853511554
 * (https://chatgpt.com/c/6b360723-43bc-83ec-a09f-63bad47d2533) via browcall_inspector.
 */
export const LIVE_CHATGPT_DIL_RESPONSE = `
<div data-chatgpt-assistant-response="">
  <h4 class="sr-only" data-conversation-role="assistant" tabindex="-1">
    <span>ChatGPT said:</span>
    <span class="hidden print:inline" aria-hidden="true">ChatGPT</span>
  </h4>
  <div data-markdown-text-style="assistant-message">
    <div data-dil-response="" data-d-direction="col">
      <p data-d-text-flow="" data-d-component="text">
        Hello. I understand you want an interactive
        <span data-d-text-flow="" data-d-component="text" data-d-default-strong="" data-d-inline="">
          <strong class="mpQUCnzl">Next.js Rendering Guide</strong>
        </span>
        that demonstrates SSR, CSR, ISR, and SSG with practical examples and explanations.
      </p>
      <p data-d-text-flow="" data-d-component="text">
        I recommend creating a dedicated <code data-d-component="code">/rendering-guide</code> page rather than expanding the homepage.
      </p>
      <ol data-d-component="list" data-d-marker="number">
        <li data-d-component="list-item">
          <div class="mWYarjJ7">
            <div data-d-component="label" data-d-list-item-content="">
              <p data-d-text-flow="" data-d-component="text">
                <span data-d-default-strong="" data-d-inline=""><strong>SSG (Static Site Generation)</strong></span>
              </p>
              <ul data-d-component="list" data-d-marker="bullet">
                <li data-d-component="list-item">
                  <div class="mWYarjJ7"><div data-d-component="label" data-d-list-item-content=""><p>Build-time HTML generation.</p></div></div>
                </li>
                <li data-d-component="list-item">
                  <div class="mWYarjJ7"><div data-d-component="label" data-d-list-item-content=""><p><code data-d-component="code">generateStaticParams()</code>.</p></div></div>
                </li>
              </ul>
            </div>
          </div>
        </li>
        <li data-d-component="list-item">
          <div class="mWYarjJ7">
            <div data-d-component="label" data-d-list-item-content="">
              <p data-d-text-flow="" data-d-component="text">
                <span data-d-default-strong="" data-d-inline=""><strong>SSR (Server-Side Rendering)</strong></span>
              </p>
              <ul data-d-component="list" data-d-marker="bullet">
                <li data-d-component="list-item">
                  <div class="mWYarjJ7"><div data-d-component="label" data-d-list-item-content=""><p>Request-time rendering.</p></div></div>
                </li>
              </ul>
            </div>
          </div>
        </li>
      </ol>
      <ul data-d-component="list" data-d-marker="bullet">
        <li data-d-component="list-item">
          <div class="mWYarjJ7"><div data-d-component="label" data-d-list-item-content=""><p><span data-d-default-strong="" data-d-inline=""><strong>A. </strong></span><code data-d-component="code">/rendering-guide</code><span data-d-default-strong="" data-d-inline=""><strong> (recommended):</strong></span> Dedicated tutorial page.</p></div></div>
        </li>
        <li data-d-component="list-item">
          <div class="mWYarjJ7"><div data-d-component="label" data-d-list-item-content=""><p><span data-d-default-strong="" data-d-inline=""><strong>B. </strong></span><code data-d-component="code">/</code><span data-d-default-strong="" data-d-inline=""><strong>:</strong></span> Expand the existing homepage.</p></div></div>
        </li>
      </ul>
    </div>
  </div>
</div>
`;

export const HTML_DATASET: HtmlDatasetCase[] = [
    // --- Live-captured ChatGPT DIL DOM ---
    {
        id: 'chatgpt-live-dil-markdown',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: LIVE_CHATGPT_DIL_RESPONSE,
        mustContain: [
            '**Next.js Rendering Guide**',
            '`/rendering-guide`',
            '1. **SSG (Static Site Generation)**',
            '- Build-time HTML generation.',
            '- `generateStaticParams()`.',
            '2. **SSR (Server-Side Rendering)**',
            '**A. `/rendering-guide` (recommended):**',
            '**B. `/`:**',
        ],
        mustNotContain: ['ChatGPT said:', '`**', '    \n'],
        description: 'Live ChatGPT DIL response with nested divs inside list items and split bold/code spans',
    },
    {
        id: 'chatgpt-live-dil-plain',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'plain',
        html: LIVE_CHATGPT_DIL_RESPONSE,
        mustContain: [
            'Next.js Rendering Guide',
            'SSG (Static Site Generation)\n',
            'Build-time HTML generation.\n',
        ],
        mustNotContain: ['ChatGPT said:', 'explanations.I recommend', 'generation.generateStaticParams'],
        description: 'Live ChatGPT DIL response decoded to readable block-separated plain text',
    },

    // --- Headings & structure ---
    {
        id: 'atx-headings-h1-to-h6',
        category: 'chatgpt',
        host: Host.ChatGPT,
        format: 'markdown',
        html: '<h1>H1</h1><h2>H2</h2><h3>H3</h3><h4>H4</h4><h5>H5</h5><h6>H6</h6><p>Body</p>',
        mustContain: ['# H1', '## H2', '### H3', '#### H4', '##### H5', '###### H6', 'Body'],
        mustNotContain: ['===', '---'],
        description: 'All headings must render as ATX (#..######), never setext underlines',
    },
    {
        id: 'hidden-and-noise-stripped',
        category: 'flexible-html',
        format: 'markdown',
        html: '<div><div hidden>SECRET_HIDDEN</div><span class="sr-only">SR_TEXT</span><div style="display: none">NONE_TEXT</div><script>alert(1)</script><style>.a{color:red}</style><button>Copy</button><p>Visible content</p></div>',
        mustContain: ['Visible content'],
        mustNotContain: ['SECRET_HIDDEN', 'SR_TEXT', 'NONE_TEXT', 'alert(1)', 'color:red', 'Copy'],
        description: 'Hidden, script, style, button, and SR-only noise must be completely stripped',
    },
    {
        id: 'details-and-definition-list',
        category: 'flexible-html',
        format: 'markdown',
        html: '<details><summary>More Info</summary><p>Expanded body.</p></details><dl><dt>API</dt><dd>REST endpoint</dd><dt>WS</dt><dd>WebSocket channel</dd></dl>',
        mustContain: ['**More Info**', 'Expanded body.', '**API**', '- REST endpoint', '**WS**', '- WebSocket channel'],
        description: 'Details/summary and definition lists convert cleanly',
    },
    {
        id: 'nested-blockquotes-with-code',
        category: 'flexible-html',
        format: 'markdown',
        html: '<blockquote><p>Outer quote</p><blockquote><p>Inner quote</p></blockquote><pre><code class="language-bash">echo ok</code></pre></blockquote>',
        mustContain: ['> Outer quote', '> > Inner quote', '> ```bash', '> echo ok'],
        description: 'Nested blockquotes preserve quote prefixes including embedded code blocks',
    },
    {
        id: 'task-list-checkboxes',
        category: 'claude',
        host: Host.Claude,
        format: 'markdown',
        html: '<ul><li><input type="checkbox" checked disabled> Done task</li><li><input type="checkbox" disabled> Open task</li></ul>',
        mustContain: ['- [x] Done task', '- [ ] Open task'],
        mustNotContain: ['*   ', '[x]  '],
        description: 'Task lists emit single-space GFM checkboxes with - bullets',
    },
    {
        id: 'safe-and-unsafe-links',
        category: 'flexible-html',
        format: 'markdown',
        html: '<p><a href="https://example.com/docs">Docs</a> and <a href="javascript:alert(1)">BadLink</a> and <a href="mailto:test@example.com">Email</a></p>',
        mustContain: ['[Docs](https://example.com/docs)', 'BadLink', '[Email](mailto:test@example.com)'],
        mustNotContain: ['javascript:'],
        description: 'Preserves safe OSC-8-compatible URLs and strips javascript: schemes',
    },

    // --- Code blocks across providers ---
    {
        id: 'chatgpt-legacy-pre-copy-chrome',
        category: 'code',
        host: Host.ChatGPT,
        format: 'markdown',
        html: '<pre><div><div><span>typescript</span><button>Copy code</button></div><div><code class="hljs language-typescript">export const x = 42;\nconsole.log(x);</code></div></div></pre>',
        mustContain: ['```typescript', 'export const x = 42;\nconsole.log(x);', '```'],
        mustNotContain: ['Copy code'],
        description: 'ChatGPT legacy <pre> strips language header/Copy button and keeps exact code',
    },
    {
        id: 'chatgpt-codemirror-code-block',
        category: 'code',
        host: Host.ChatGPT,
        format: 'markdown',
        html: '<div data-d-component="code-block"><div class="header"><span>python</span><button>Copy</button></div><div class="cm-editor"><div class="cm-content"><div class="cm-line">def greet(name):</div><div class="cm-line">    return f"hi {name}"</div><div class="cm-line"><br></div><div class="cm-line">print(greet("ai"))</div></div></div></div>',
        mustContain: ['```python', 'def greet(name):\n    return f"hi {name}"\n\nprint(greet("ai"))'],
        mustNotContain: ['Copy'],
        description: 'ChatGPT CodeMirror block preserves indentation and blank lines',
    },
    {
        id: 'gemini-custom-code-block',
        category: 'gemini',
        host: Host.Gemini,
        format: 'markdown',
        html: '<code-block><div class="code-block-decoration"><span>bash</span><button>Copy code</button></div><pre><code class="code-container">npm run build && npm test</code></pre></code-block>',
        mustContain: ['```bash\nnpm run build && npm test\n```'],
        mustNotContain: ['Copy code'],
        description: 'Gemini <code-block> custom element decodes cleanly with bash language',
    },
    {
        id: 'claude-code-block-copy-chrome',
        category: 'claude',
        host: Host.Claude,
        format: 'markdown',
        html: '<div class="standard-markdown"><pre><div class="header">python</div><div data-testid="code-block-copy">Copy</div><code>print("hello")</code></pre><div data-testid="message-actions"><button>Retry</button></div></div>',
        mustContain: ['```python\nprint("hello")\n```'],
        mustNotContain: ['Copy', 'Retry'],
        description: 'Claude.ai .standard-markdown strips copy/message-action chrome',
    },
    {
        id: 'backtick-fence-collision',
        category: 'code',
        format: 'markdown',
        html: '<pre><code class="language-markdown">```js\nconst a = 1;\n```</code></pre>',
        mustContain: ['````markdown\n```js\nconst a = 1;\n```\n````'],
        description: 'Nested triple backticks upgrade outer fence to 4 backticks',
    },
    {
        id: 'unlabeled-code-block-windows-path',
        category: 'code',
        format: 'markdown',
        html: '<pre><code>C:\\_projects\\new_test\\app.ts</code></pre>',
        mustContain: ['```text\nC:\\_projects\\new_test\\app.ts\n```'],
        description: 'Unlabeled code block gets explicit text language so terminal preserves backslashes & underscores',
    },

    // --- Math / LaTeX ---
    {
        id: 'katex-inline-and-display',
        category: 'math',
        host: Host.ChatGPT,
        format: 'markdown',
        html: '<p>Inline <span class="katex"><span class="katex-mathml"><math><semantics><mrow><msup><mi>x</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">x^2 + 1</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">x2+1</span></span> end.</p><div class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><mrow></mrow><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">E=mc2</span></span></div>',
        mustContain: ['$x^2 + 1$', '$$\nE = mc^2\n$$'],
        mustNotContain: ['x2+1', 'E=mc2'],
        description: 'KaTeX extracts TeX annotations once without duplicating visual aria-hidden HTML',
    },
    {
        id: 'mathjax-data-math',
        category: 'math',
        format: 'markdown',
        html: '<p>Value <mjx-container data-math="\\alpha + \\beta" display="false"><span>a+b</span></mjx-container></p>',
        mustContain: ['$\\alpha + \\beta$'],
        mustNotContain: ['a+b'],
        description: 'MathJax/data-math nodes extract raw TeX source',
    },

    // --- Tables ---
    {
        id: 'table-pipe-in-code-cell',
        category: 'tables',
        format: 'markdown',
        html: '<table><thead><tr><th>Cmd</th><th>Desc</th></tr></thead><tbody><tr><td><code>grep a | wc -l</code></td><td>Count lines</td></tr></tbody></table>',
        mustContain: ['| Cmd | Desc |', '| --- | --- |', '| `grep a \\| wc -l` | Count lines |'],
        description: 'Pipes inside inline code inside table cells must be escaped as \\| for GFM/marked',
    },
    {
        id: 'table-no-thead-br-p-alignment-colspan',
        category: 'tables',
        format: 'markdown',
        html: '<table><tbody><tr><th align="left">Item</th><th style="text-align: center">Lines</th><th align="right">Qty</th></tr><tr><td><p>Part 1</p><p>Part 2</p></td><td>A<br>B</td><td>5</td></tr><tr><td colspan="2">Span row</td><td>9</td></tr></tbody></table>',
        mustContain: [
            '| Item | Lines | Qty |',
            '| :--- | :---: | ---: |',
            '| Part 1<br>Part 2 | A<br>B | 5 |',
            '| Span row |  | 9 |',
        ],
        description: 'Table without <thead>, multi-line cells, alignments, and colspan normalize cleanly',
    },

    // --- Citations / Perplexity ---
    {
        id: 'perplexity-prose-citations',
        category: 'perplexity',
        host: Host.PerplexityAI,
        format: 'markdown',
        html: '<div class="prose"><h2>Overview</h2><p>TypeScript adds static types<a class="citation" href="https://www.typescriptlang.org/docs/" aria-label="TS Docs">1</a> and compiles cleanly<a class="citation" href="https://www.typescriptlang.org/docs/" aria-label="TS Docs">1</a>.</p><pre><code class="language-ts">const n: number = 1;</code></pre><table><thead><tr><th>Feature</th><th>Support</th></tr></thead><tbody><tr><td>Types</td><td>Yes</td></tr></tbody></table></div>',
        mustContain: [
            '## Overview',
            '[1]',
            '```typescript\nconst n: number = 1;\n```',
            '| Feature | Support |',
            '--- References ---',
            'https://www.typescriptlang.org/docs/',
        ],
        minCitations: 1,
        description: 'Perplexity .prose keeps headings, code, tables, and deduplicated citations',
    },
    {
        id: 'chatgpt-citation-pill',
        category: 'chatgpt',
        host: Host.ChatGPT,
        format: 'markdown',
        html: '<p>See docs<span data-testid="webpage-citation-pill"><a href="https://nextjs.org/docs" aria-label="Next.js Docs">nextjs.org</a></span>.</p>',
        mustContain: ['[1]'],
        minCitations: 1,
        description: 'ChatGPT webpage-citation-pill extracts structured citations cleanly',
    },

    // --- JSON ---
    {
        id: 'json-fenced-in-prose-with-copy-chrome',
        category: 'json',
        host: Host.ChatGPT,
        format: 'json',
        html: '<p>Here is the JSON:</p><pre><div><span>json</span><button>Copy code</button></div><code class="language-json">{"msg": "it\'s   fine", "count": 2}</code></pre><p>Hope this helps!</p>',
        exactJson: { msg: "it's   fine", count: 2 },
        description: 'Extracts JSON from fenced <pre> inside prose while preserving apostrophes & spaces',
    },
    {
        id: 'json-trailing-comma-and-apostrophe',
        category: 'json',
        format: 'json',
        html: '<pre><code>{"msg": "don\'t break", "arr": [1, 2,],}</code></pre>',
        exactJson: { msg: "don't break", arr: [1, 2] },
        description: 'Removes trailing commas outside strings without corrupting apostrophes inside strings',
    },
    {
        id: 'json-prose-balanced-array',
        category: 'json',
        format: 'json',
        html: '<p>Result: [{"name": "a   b"}, {"name": "c\\"}d"}] — done.</p>',
        exactJson: [{ name: 'a   b' }, { name: 'c"}d' }],
        description: 'Balanced scanner handles arrays, escaped quotes, and multi-space strings in prose',
    },
    {
        id: 'json-html-entities',
        category: 'json',
        format: 'json',
        html: '<pre><code>{&quot;cmd&quot;: &quot;a &amp;&amp; b&quot;}</code></pre>',
        exactJson: { cmd: 'a && b' },
        description: 'Decodes HTML entities when parsing JSON payloads',
    },

    // --- Plain text ---
    {
        id: 'plain-block-and-table-separation',
        category: 'plain',
        format: 'plain',
        html: '<h2>Title</h2><p>First sentence.</p><p>Second sentence.</p><ul><li>One</li><li>Two</li></ul><table><tr><th>K</th><th>V</th></tr><tr><td>a</td><td>1</td></tr></table><pre><code>  indented()\n    line2()</code></pre>',
        mustContain: [
            'Title\n\nFirst sentence.\n\nSecond sentence.',
            'One\nTwo',
            'K | V',
            'a | 1',
            '  indented()\n    line2()',
        ],
        mustNotContain: ['sentence.Second', 'OneTwo'],
        description: 'Plain decoder preserves block breaks, table separators, and code indentation',
    },

    // --- Sanitized HTML output ---
    {
        id: 'html-sanitized-output',
        category: 'flexible-html',
        format: 'html',
        html: '<div><script>evil()</script><p style="color:red" onclick="x()">Safe <a href="javascript:alert(1)">link</a></p><pre><div><span>ts</span><button>Copy</button></div><code class="language-ts">const a = 1;</code></pre></div>',
        mustContain: ['<p>Safe <a>link</a></p>', '<pre><code class="language-typescript">const a = 1;</code></pre>'],
        mustNotContain: ['<script>', 'onclick', 'style=', 'javascript:', 'Copy'],
        description: 'HTML decoder returns sanitized normalized semantic HTML',
    },

    // --- Entities & Zero-width ---
    {
        id: 'entities-and-zero-width-chars',
        category: 'flexible-html',
        format: 'markdown',
        html: '<p>A&nbsp;&amp;&nbsp;B\u200B\uFEFF &lt;tag&gt; &#x1F680;</p>',
        mustContain: ['A & B', '<tag>', '🚀'],
        mustNotContain: ['\u200B', '\uFEFF', '\u00A0'],
        description: 'Normalizes NBSP, strips zero-width chars, and decodes entities/emoji',
    },

    // --- Live ChatGPT modern [data-client-defined-widget="code_block"] fixtures (tab 1853511554 msg #1) ---
    {
        id: 'chatgpt-live-widget-tsx-copy-code',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-client-defined-widget="code_block"><div data-language="tsx" data-chatgpt-copy-code="// app/users/page.tsx&#10;export default async function UsersPage() {&#10;  const response = await fetch(&#10;    'https://jsonplaceholder.typicode.com/users'&#10;  );&#10;  return &lt;main&gt;&lt;h1&gt;Users&lt;/h1&gt;&lt;/main&gt;;&#10;}"><div data-code-block="true" data-markdown-copy="code-block" data-language="typescript"><div data-markdown-copy="exclude"><svg></svg><div>TypeScript</div><div data-code-block-controls="true"><button>Copy</button></div></div><div class="chatgpt-code-scrollport"><pre><code><span>// app/users/page.tsx</span><span>\n</span><span>export default async function UsersPage() {</span></code></pre></div></div></div></div>`,
        mustContain: [
            '```tsx\n// app/users/page.tsx\nexport default async function UsersPage() {',
            "    'https://jsonplaceholder.typicode.com/users'",
            '  return <main><h1>Users</h1></main>;\n}',
        ],
        mustNotContain: ['TypeScript\n\n', 'Copy'],
        description: 'ChatGPT code_block widget prefers exact data-chatgpt-copy-code and strips data-markdown-copy=exclude header',
    },
    {
        id: 'chatgpt-live-widget-terminal-no-pre',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-client-defined-widget="code_block"><div data-language="text"><div data-code-block="true" data-markdown-copy="code-block" data-language="plaintext"><div data-markdown-copy="exclude"><div>Plain text</div><div data-code-block-controls="true"><button>Wrap</button></div></div><div data-code-block-source="true"><code data-language="plaintext" class="whitespace-pre! block"><span>▲ Next.js 16.5.3\n- Local: http://localhost:3000\n\n✓ Starting...\n✓ Ready in 850ms\n\nGET /users 200 in 120ms</span></code></div></div></div></div>`,
        mustContain: [
            '```text\n▲ Next.js 16.5.3\n- Local: http://localhost:3000\n\n✓ Starting...\n✓ Ready in 850ms\n\nGET /users 200 in 120ms\n```',
        ],
        mustNotContain: ['Plain text', 'Wrap'],
        description: 'ChatGPT terminal output widget WITHOUT <pre> preserves newlines and strips header',
    },
    {
        id: 'chatgpt-live-widget-http-response-no-pre',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-client-defined-widget="code_block"><div data-language="http"><div data-code-block="true" data-markdown-copy="code-block" data-language="http"><div data-markdown-copy="exclude"><div>HTTP</div></div><div data-code-block-source="true"><code data-language="http" class="whitespace-pre! block"><span><span><span class="hljs-keyword">HTTP</span>/<span class="hljs-number">1.1 200 </span><span class="hljs-string">OK</span></span>\n<span><span class="hljs-attr">Content-Type</span>: <span class="hljs-string">application/json</span></span>\n<span><span class="hljs-attr">Cache-Control</span>: <span class="hljs-string">public, max-age=60</span></span>\n<span></span>\n<span>{</span>\n<span>  <span class="hljs-attr">"products"</span>: [</span>\n<span>    { <span class="hljs-attr">"id"</span>: <span class="hljs-number">1</span>, <span class="hljs-attr">"name"</span>: <span class="hljs-string">"Laptop" </span>}</span>\n<span>  ]</span>\n<span>}</span></span></code></div></div></div></div>`,
        mustContain: [
            '```http\nHTTP/1.1 200 OK\nContent-Type: application/json\nCache-Control: public, max-age=60',
            '"products": [',
            '"name": "Laptop"',
        ],
        mustNotContain: ['HTTP\n\nHTTP/1.1'],
        description: 'ChatGPT HTTP response widget WITHOUT <pre> keeps every header line and JSON indentation intact',
    },
    {
        id: 'chatgpt-live-widget-file-tree-no-pre',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-client-defined-widget="code_block"><div data-language="text"><div data-code-block="true" data-markdown-copy="code-block" data-language="plaintext"><div data-markdown-copy="exclude"><div>Plain text</div></div><div data-code-block-source="true"><code data-language="plaintext" class="whitespace-pre! block"><span>app/\n├── api/\n│   └── products/\n│       └── route.ts\n├── users/\n│   └── page.tsx\n└── page.tsx</span></code></div></div></div></div>`,
        mustContain: [
            '```text\napp/\n├── api/\n│   └── products/\n│       └── route.ts\n├── users/\n│   └── page.tsx\n└── page.tsx\n```',
        ],
        description: 'ChatGPT file tree widget preserves ASCII tree newlines and indentation',
    },
    {
        id: 'chatgpt-live-widget-yaml-xml-env',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-client-defined-widget="code_block"><div data-language="yaml" data-chatgpt-copy-code="name: nextjs-rendering-demo&#10;version: 1.0.0&#10;rendering:&#10;  - SSR&#10;  - CSR"><div data-code-block="true" data-markdown-copy="code-block" data-language="yaml"><div data-markdown-copy="exclude"><div>YAML</div></div><pre><code>partial</code></pre></div></div></div><div data-client-defined-widget="code_block"><div data-language="xml" data-chatgpt-copy-code="&lt;page&gt;&#10;  &lt;title&gt;Next.js Rendering Demo&lt;/title&gt;&#10;  &lt;strategy&gt;SSR&lt;/strategy&gt;&#10;&lt;/page&gt;"><div data-code-block="true" data-markdown-copy="code-block" data-language="xml"><div data-markdown-copy="exclude"><div>XML</div></div><pre><code>partial</code></pre></div></div></div>`,
        mustContain: [
            '```yaml\nname: nextjs-rendering-demo\nversion: 1.0.0\nrendering:\n  - SSR\n  - CSR\n```',
            '```xml\n<page>\n  <title>Next.js Rendering Demo</title>\n  <strategy>SSR</strategy>\n</page>\n```',
        ],
        description: 'ChatGPT YAML and XML widgets decode accurately without losing lines or characters',
    },
    {
        id: 'chatgpt-live-dil-table-data-d-align',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-d-component="table"><table class="RMfgW8Sa"><tbody><tr data-d-component="table-row"><th data-d-component="table-cell" data-d-align="end"><p><span data-d-stream-run="">#</span></p></th><th data-d-component="table-cell"><p><span data-d-stream-run="">Property</span></p></th><th data-d-component="table-cell"><p><span data-d-stream-run="">Example</span></p></th></tr><tr data-d-component="table-row"><td data-d-align="end"><p>1</p></td><td><p>Endpoint</p></td><td><p><code data-d-component="code">/api/products</code></p></td></tr></tbody></table></div>`,
        mustContain: [
            '| # | Property | Example |',
            '| ---: | --- | --- |',
            '| 1 | Endpoint | `/api/products` |',
        ],
        description: 'ChatGPT DIL table with data-d-align="end" and data-d-stream-run renders aligned GFM table',
    },
    {
        id: 'chatgpt-live-segmented-control',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-d-component="segmented-control"><div role="radiogroup"><div class="BDEPMKhy"></div><button type="button" data-state="on" role="radio" aria-checked="true" aria-label="TypeScript" data-d-component="segmented-control-option"><span>TypeScript</span></button><button type="button" data-state="off" role="radio" aria-checked="false" aria-label="JavaScript" data-d-component="segmented-control-option"><span>JavaScript</span></button></div></div>`,
        mustContain: ['**TypeScript** | JavaScript'],
        description: 'ChatGPT segmented-control renders active/inactive tab labels cleanly',
    },

    // --- Image tags (img, picture, srcset, lazy data-src, figure/figcaption, tracking pixels, unsafe schemes) ---
    {
        id: 'image-basic-and-title',
        category: 'flexible-html',
        format: 'markdown',
        html: '<p><img src="https://example.com/arch.png" alt="System [v2] diagram" title="Architecture"></p>',
        mustContain: ['![System [v2\\] diagram](https://example.com/arch.png "Architecture")'],
        description: 'Image tag escapes alt brackets and preserves src and title',
    },
    {
        id: 'image-picture-srcset-and-lazy',
        category: 'flexible-html',
        format: 'markdown',
        html: '<picture><source srcset="https://example.com/a-400.webp 400w, https://example.com/a-1200.webp 1200w" type="image/webp"><img alt="Hero"></picture><img data-src="https://example.com/lazy.jpg" alt="Lazy"><img width="1" height="1" src="https://tracker.example.com/p.gif" alt="px">',
        mustContain: [
            '![Hero](https://example.com/a-1200.webp)',
            '![Lazy](https://example.com/lazy.jpg)',
        ],
        mustNotContain: ['a-400.webp', 'tracker.example.com'],
        description: 'Handles <picture>/<source srcset> best-res selection, data-src lazy loading, and strips 1x1 tracking pixels',
    },
    {
        id: 'image-figure-figcaption',
        category: 'flexible-html',
        format: 'markdown',
        html: '<figure><img src="https://example.com/chart.png"><figcaption>Revenue Growth</figcaption></figure><figure><img src="https://example.com/logo.png" alt="Logo"><figcaption>Official Brand Mark</figcaption></figure>',
        mustContain: [
            '![Revenue Growth](https://example.com/chart.png)',
            '![Logo](https://example.com/logo.png)',
            '_Official Brand Mark_',
        ],
        mustNotContain: ['_Revenue Growth_'],
        description: 'Promotes figcaption to alt when missing (no duplicate) and keeps distinct captions italicized',
    },
    {
        id: 'image-unsafe-and-data-uri',
        category: 'flexible-html',
        format: 'markdown',
        html: '<p><img src="javascript:alert(1)" alt="BadJS"><img src="data:image/svg+xml,<svg onload=alert(1)></svg>" alt="BadSVG"><img src="data:image/png;base64,iVBORw0KGgo=" alt="TinyPng"></p>',
        mustContain: ['BadJS', 'BadSVG', '![TinyPng](data:image/png;base64,iVBORw0KGgo=)'],
        mustNotContain: ['javascript:', 'image/svg+xml'],
        description: 'Blocks javascript:/SVG data URIs while allowing safe raster data:image/png URIs',
    },
    {
        id: 'image-plain-text-output',
        category: 'plain',
        format: 'plain',
        html: '<p>See: <img src="https://example.com/pic.png" alt="Diagram"></p><p><img src="data:image/png;base64,AAAA" alt="InlinePNG"></p>',
        mustContain: ['[Image: Diagram] (https://example.com/pic.png)', '[Image: InlinePNG]'],
        mustNotContain: ['base64,AAAA'],
        description: 'Plain decoder renders readable image placeholders and omits raw base64 blobs',
    },
    {
        id: 'image-html-sanitized',
        category: 'flexible-html',
        format: 'html',
        html: '<div><img src="https://example.com/ok.png" alt="OK" onerror="alert(1)"><img src="javascript:alert(1)" alt="Blocked"></div>',
        mustContain: ['<img src="https://example.com/ok.png" alt="OK">', 'Blocked'],
        mustNotContain: ['onerror', 'javascript:'],
        description: 'HTML decoder sanitizes image src and strips inline event handlers',
    },
    {
        id: 'chatgpt-live-image-frame-overlay',
        category: 'chatgpt-live',
        host: Host.ChatGPT,
        format: 'markdown',
        html: `<div data-dil-response=""><p>Here's a random image from the internet:</p><div data-d-component="box" data-d-image-frame=""><div data-d-component="image"><img alt="Galleries — JOHN WEATHERBY" src="https://images.openai.com/static-rsc-4/abc?purpose=inline"><div data-d-image-loading=""><div data-d-component="loading-block"></div></div><div><button aria-label="Open Galleries — JOHN WEATHERBY"></button></div><div class="overlay"><a aria-label="weatherbystudios.com" href="https://weatherbystudios.com/galleries?utm_source=chatgpt.com"><span>weatherbystudios.com</span></a></div></div></div><p><strong>Mountain lake with a rainbow and red wildflowers.</strong></p><p>Source: <span data-d-component="popover-trigger"><a data-d-component="link" href="https://weatherbystudios.com/galleries?utm_source=chatgpt.com">John Weatherby Photography</a></span></p></div>`,
        mustContain: [
            "Here's a random image from the internet:",
            '![Galleries — JOHN WEATHERBY](https://images.openai.com/static-rsc-4/abc?purpose=inline)',
            '**Mountain lake with a rainbow and red wildflowers.**',
            'Source: [John Weatherby Photography](https://weatherbystudios.com/galleries?utm_source=chatgpt.com)',
        ],
        mustNotContain: ['[weatherbystudios.com]', 'Open Galleries'],
        description: 'ChatGPT DIL image frame strips overlay source pill/buttons and keeps clean image + caption + source link',
    },
];

/**
 * Progressive streaming HTML snapshots for verifying prefix stability.
 */
export const STREAMING_HTML_SNAPSHOTS: string[] = [
    '<p>Summary</p>',
    '<p>Summary</p><h2>Steps</h2>',
    '<p>Summary</p><h2>Steps</h2><ul><li>First item</li></ul>',
    '<p>Summary</p><h2>Steps</h2><ul><li>First item</li><li>Second item</li></ul>',
    '<p>Summary</p><h2>Steps</h2><ul><li>First item</li><li>Second item</li></ul><pre><code class="language-bash">echo done</code></pre>',
];
