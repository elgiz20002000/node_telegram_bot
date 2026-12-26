import { test } from "node:test";
import assert from "node:assert/strict";
import { sendChunkedReply } from "./sendChunkedReply.ts";

function fakeBot(onSend: (text: string, options: any) => void = () => undefined) {
    const sent: { text: string; parseMode?: string }[] = [];
    const sendMessage = async (_chatId: number, text: string, options: any) => {
        onSend(text, options);
        sent.push({ text, parseMode: options.parse_mode });
    };
    return { sent, sendMessage } as any;
}

test("a short reply is one formatted message", async () => {
    const bot = fakeBot();
    await sendChunkedReply(bot, 1, "**hi**", {});
    assert.deepEqual(bot.sent, [{ text: "<b>hi</b>", parseMode: "HTML" }]);
});

test("a long reply is split at line breaks without losing text", async () => {
    const bot = fakeBot();
    const text = Array.from({ length: 300 }, (_, i) => `line ${i} ${"x".repeat(30)}`).join("\n");
    await sendChunkedReply(bot, 1, text, {});
    assert.ok(bot.sent.length > 1);
    assert.ok(bot.sent.every((m: any) => m.text.length <= 4096));
    assert.equal(bot.sent.map((m: any) => m.text).join("\n"), text);
});

test("a long reply without line breaks is still split", async () => {
    const bot = fakeBot();
    await sendChunkedReply(bot, 1, "x".repeat(5000), {});
    assert.deepEqual(bot.sent.map((m: any) => m.text.length), [4000, 1000]);
});

test("a code block split across messages stays a code block in each", async () => {
    const bot = fakeBot();
    const code = Array.from({ length: 300 }, (_, i) => `line ${i} ${"x".repeat(20)}`).join("\n");
    await sendChunkedReply(bot, 1, `Look:\n\`\`\`py\n${code}\n\`\`\`\nDone`, {});
    assert.ok(bot.sent.length > 1);
    for (const { text } of bot.sent) assert.equal(text.match(/<pre><code class="language-py">[^<]+<\/code><\/pre>/g)?.length, 1);
    assert.match(bot.sent.at(-1).text, /Done$/);
});

test("formatting Telegram rejects falls back to the original text", async () => {
    const bot = fakeBot((_text, options) => {
        if (options.parse_mode) throw new Error("ETELEGRAM: 400 Bad Request: can't parse entities: ...");
    });
    await sendChunkedReply(bot, 1, "*oops", {});
    assert.deepEqual(bot.sent, [{ text: "*oops", parseMode: undefined }]);
});

test("other send errors are passed on, so the job retries instead of sending twice", async () => {
    let attempts = 0;
    const bot = fakeBot(() => {
        attempts++;
        throw new Error("EFATAL: socket hang up");
    });
    await assert.rejects(sendChunkedReply(bot, 1, "hi", {}), /socket hang up/);
    assert.equal(attempts, 1);
});
