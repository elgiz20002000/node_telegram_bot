import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownToTelegramHtml } from "./markdownToTelegramHtml.ts";

function converts(name: string, cases: [markdown: string, html: string][]): void {
    test(name, () => {
        for (const [markdown, html] of cases) assert.equal(markdownToTelegramHtml(markdown), html);
    });
}

converts("emphasis", [
    ["**bold** and __bold__", "<b>bold</b> and <b>bold</b>"],
    ["*italic* and _italic_", "<i>italic</i> and <i>italic</i>"],
    ["***both***", "<b><i>both</i></b>"],
    ["**bold with *italic* inside**", "<b>bold with <i>italic</i> inside</b>"],
    ["~~gone~~", "<s>gone</s>"],
    ["**a**/**b**", "<b>a</b>/<b>b</b>"],
]);

converts("symbols that aren't emphasis are left alone", [
    ["2 * 3 * 4 and 2*3*4", "2 * 3 * 4 and 2*3*4"],
    ["snake_case_name", "snake_case_name"],
    ["an unclosed **star", "an unclosed **star"],
    ["\\*literal\\*", "*literal*"],
]);

converts("HTML characters are escaped", [["a < b && b > c <script>", "a &lt; b &amp;&amp; b &gt; c &lt;script&gt;"]]);

converts("headings, lists, quotes and rules", [
    ["# Title\ntext", "<b>Title</b>\ntext"],
    ["### **Already bold** ###", "<b>Already bold</b>"],
    ["- one\n* two\n  - **nested**\n1. first", "• one\n• two\n  • <b>nested</b>\n1. first"],
    ["> line 1\n> line 2\nafter", "<blockquote>line 1\nline 2</blockquote>\nafter"],
    ["a\n\n---\n\nb", "a\n\n———\n\nb"],
]);

converts("code is shown literally", [
    ["use `a < **b**`", "use <code>a &lt; **b**</code>"],
    ["```ts\nconst a = b * c * d;\n# no heading\n```\nafter", '<pre><code class="language-ts">const a = b * c * d;\n# no heading</code></pre>\nafter'],
    ["```\nplain\n```", "<pre>plain</pre>"],
    ["```\nnever closed", "<pre>never closed</pre>"],
]);

converts("links keep their address intact", [
    ["[a **b**](https://x.com/a_b_c?q=1&r=2)", '<a href="https://x.com/a_b_c?q=1&amp;r=2">a <b>b</b></a>'],
    ["https://x.com/_a_b_", "https://x.com/_a_b_"],
]);

converts("tables become monospaced, since Telegram has none", [
    ["| a | b |\n|---|---|\n| 1 | 2 |\nafter", "<pre>| a | b |\n|---|---|\n| 1 | 2 |</pre>\nafter"],
]);
