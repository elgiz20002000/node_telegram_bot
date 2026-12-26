import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import TelegramBot from "node-telegram-bot-api";
import { startReplyDraft } from "./replyDraft.ts";

const msg = { message_id: 7, message_thread_id: 3, chat: { id: 1, type: "private" } } as any;

function fakeBot(onRequest: (form: any) => unknown = () => undefined) {
    const forms: any[] = [];
    const _request = async (_method: string, { form }: any) => {
        forms.push(form);
        await onRequest(form);
    };
    return { forms, bot: { _request } as any };
}

test("drafts go out through the real library as Telegram expects them", async (t) => {
    const requests: { url?: string; form: Record<string, string> }[] = [];
    const server = http.createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        requests.push({ url: req.url, form: Object.fromEntries(new URLSearchParams(body)) });
        res.setHeader("content-type", "application/json").end('{"ok":true,"result":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    const bot = new TelegramBot("T", { polling: false, baseApiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });

    const draft = startReplyDraft(bot, msg);
    draft.update("**hi**");
    await sleep(100);
    await draft.finish();

    assert.deepEqual(requests, [
        {
            url: "/botT/sendMessageDraft",
            form: { chat_id: "1", message_thread_id: "3", draft_id: "7", text: "<b>hi</b>", parse_mode: "HTML" },
        },
    ]);
});

test("fast updates are combined and the newest text wins", async () => {
    const { forms, bot } = fakeBot();
    const draft = startReplyDraft(bot, msg, { intervalMs: 50 });
    for (let i = 1; i <= 20; i++) draft.update(`text ${i}`);
    await sleep(80);
    await draft.finish();
    assert.deepEqual(forms.map((form) => form.text), ["text 1", "text 20"]);
});

test("nothing is sent after finish, which waits for a draft on its way", async () => {
    let arrived = false;
    const { forms, bot } = fakeBot(async () => {
        await sleep(50);
        arrived = true;
    });
    const draft = startReplyDraft(bot, msg, { intervalMs: 1 });
    draft.update("a");
    draft.update("ab");
    await draft.finish();
    assert.equal(arrived, true);
    draft.update("abc");
    await sleep(20);
    assert.equal(forms.length, 1);
});

test("a draft that hangs can't hold up the reply", async () => {
    const { bot } = fakeBot(() => new Promise(() => undefined));
    const draft = startReplyDraft(bot, msg, { finishTimeoutMs: 20 });
    draft.update("a");
    await draft.finish();
});

test("after an error no more drafts are tried", async (t) => {
    t.mock.method(console, "error", () => undefined);
    const { forms, bot } = fakeBot(() => Promise.reject(new Error("429")));
    const draft = startReplyDraft(bot, msg, { intervalMs: 1 });
    draft.update("a");
    await sleep(20);
    draft.update("ab");
    await sleep(20);
    await draft.finish();
    assert.equal(forms.length, 1);
});

test("half-written formatting Telegram rejects is shown as plain text", async () => {
    const { forms, bot } = fakeBot((form) => {
        if (form.parse_mode) throw new Error("ETELEGRAM: 400 Bad Request: can't parse entities");
    });
    const draft = startReplyDraft(bot, msg);
    draft.update("**a *b** c*");
    await sleep(20);
    await draft.finish();
    assert.equal(forms.at(-1).text, "**a *b** c*");
    assert.equal(forms.at(-1).parse_mode, undefined);
});

test("a reply too long for one message shows the part being written", async () => {
    const { forms, bot } = fakeBot();
    const draft = startReplyDraft(bot, msg);
    draft.update("x".repeat(4000) + "the end");
    await sleep(20);
    await draft.finish();
    assert.equal(forms[0].text, "the end");
});
