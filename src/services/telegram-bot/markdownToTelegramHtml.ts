function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Private-use characters that mark a finished piece of HTML in the text; stripped from the input first. */
const OPEN = "\uE000";
const CLOSE = "\uE001";

/** Emphasis markers only count at word edges, so `snake_case` and `2*3*4` stay as they are. */
const BEFORE = String.raw`(?<![\p{L}\p{N}_*])`;
const AFTER = String.raw`(?![\p{L}\p{N}_*])`;

function emphasis(marker: string): RegExp {
    return new RegExp(`${BEFORE}${marker}(?=\\S)(.+?)(?<=\\S)${marker}${AFTER}`, "gu");
}

/**
 * Converts the Markdown models write into the small set of HTML tags
 * Telegram accepts. Telegram's own Markdown modes don't fit: the old one has
 * no `**bold**` or headings, the new one rejects any unescaped punctuation.
 * Unusual nesting can still produce HTML Telegram refuses, so callers need a
 * plain-text fallback.
 */
export function markdownToTelegramHtml(markdown: string): string {
    const finished: string[] = [];
    /** Sets HTML aside so later replacements can't touch what's inside it. */
    const protect = (html: string) => `${OPEN}${finished.push(html) - 1}${CLOSE}`;

    const text = markdown
        .replace(/[\uE000\uE001]/g, "")
        .replace(
            /^[ \t]*```([^\n`]*)\n([\s\S]*?)(?:\n?^[ \t]*```[ \t]*$|\n?(?![\s\S]))/gm,
            (_match, language: string, code: string) => {
                const name = language.trim().split(/\s/)[0]!;
                const html = escapeHtml(code);
                return protect(
                    name ? `<pre><code class="language-${escapeHtml(name)}">${html}</code></pre>` : `<pre>${html}</pre>`,
                );
            },
        )
        .replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (_match, _ticks, code: string) =>
            protect(`<code>${escapeHtml(code)}</code>`),
        )
        .replace(/^\|.*\|[ \t]*(?:\n\|.*\|[ \t]*)+/gm, (table) => protect(`<pre>${escapeHtml(table)}</pre>`))
        .replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, (_match, char: string) => protect(escapeHtml(char)))
        .replace(
            /!?\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
            (_match, label: string, url: string) => `${protect(`<a href="${escapeHtml(url)}">`)}${label}${protect("</a>")}`,
        )
        .replace(/https?:\/\/[^\s<>\uE000\uE001*]+/g, (url) => protect(escapeHtml(url)));

    return escapeHtml(text)
        .replace(/^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "———")
        .replace(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, (_match, title: string) => `<b>${title.replace(/\*\*|__/g, "")}</b>`)
        .replace(/^([ \t]*)[-*+][ \t]+/gm, "$1• ")
        .replace(/^&gt;.*(?:\n&gt;.*)*/gm, (quote) => `<blockquote>${quote.replace(/^&gt; ?/gm, "")}</blockquote>`)
        .replace(emphasis(String.raw`\*\*\*`), "<b><i>$1</i></b>")
        .replace(emphasis(String.raw`\*\*`), "<b>$1</b>")
        .replace(emphasis("__"), "<b>$1</b>")
        .replace(emphasis(String.raw`\*`), "<i>$1</i>")
        .replace(emphasis("_"), "<i>$1</i>")
        .replace(emphasis("~~"), "<s>$1</s>")
        .replace(/\uE000(\d+)\uE001/g, (_match, index: string) => finished[Number(index)]!);
}
