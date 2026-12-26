import { test } from "node:test";
import assert from "node:assert/strict";
import TelegramBot from "node-telegram-bot-api";
import { settle, setupTestApp } from "../../../testing/testApp.ts";

const { pool } = await setupTestApp();
const { registerTelegramEventHandlers } = await import("./index.ts");
const { withAssistantTurn } = await import("./withAssistantTurn.ts");

/** The real library routes the update; only the outgoing send is replaced. */
async function receive(message: object, send?: () => Promise<any>) {
    const bot = new TelegramBot("test", { polling: false });
    const sent: string[] = [];
    const turns: string[] = [];
    bot.sendMessage = (async (_chatId: number, text: string) => {
        sent.push(text);
        return send ? send() : { message_id: 5 };
    }) as any;
    registerTelegramEventHandlers(bot, async (_bot, _msg, kind) => void turns.push(kind));
    bot.processUpdate({
        update_id: 1,
        message: { message_id: 1, date: 0, chat: { id: 1, type: "private" }, ...message },
    } as any);
    await settle();
    return { sent, turns };
}

test("/start greets the user", async () => {
    for (const text of ["/start", "/start from-a-link"]) {
        const { sent, turns } = await receive({ text });
        assert.equal(sent.length, 1);
        assert.match(sent[0]!, /assistant/);
        assert.deepEqual(turns, []);
    }
});

test("/help and /reset answer", async () => {
    assert.match((await receive({ text: "/help" })).sent[0]!, /Commands/);
    assert.match((await receive({ text: "/reset" })).sent[0]!, /fresh conversation/);
});

test("/delete is routed and listed in /help", async () => {
    assert.match((await receive({ text: "/delete" })).sent[0]!, /\/delete confirm/);
    assert.match((await receive({ text: "/help" })).sent[0]!, /\/delete/);
});

test("an unknown command points to /help", async () => {
    const { sent, turns } = await receive({ text: "/nope" });
    assert.match(sent[0]!, /\/help/);
    assert.deepEqual(turns, []);
});

test("text that merely starts with a slash is a normal message", async () => {
    assert.deepEqual((await receive({ text: "/usr/bin is what?" })).turns, ["text"]);
});

test("text, voice, photos and documents each start a turn", async () => {
    assert.deepEqual((await receive({ text: "hi" })).turns, ["text"]);
    assert.deepEqual((await receive({ voice: { file_id: "v" } })).turns, ["voice"]);
    assert.deepEqual((await receive({ photo: [{ file_id: "p" }] })).turns, ["photo"]);
    assert.deepEqual((await receive({ document: { file_id: "d" } })).turns, ["document"]);
});

test("unsupported message types get an explanation", async () => {
    // Telegram sends GIFs with both `animation` and `document` set.
    for (const message of [{ sticker: {} }, { video: {} }, { audio: {} }, { animation: {}, document: { file_id: "d" } }]) {
        const { sent, turns } = await receive(message);
        assert.equal(sent.length, 1, JSON.stringify(message));
        assert.match(sent[0]!, /text, voice messages, photos and documents/);
        assert.deepEqual(turns, []);
    }
});

test("group messages are ignored", async () => {
    const chat = { id: -1, type: "group" };
    for (const message of [{ text: "/start" }, { text: "/nope" }, { sticker: {} }]) {
        assert.deepEqual((await receive({ ...message, chat })).sent, []);
    }
});

// An unhandled rejection fails the test run, just as it would crash the bot.
test("a command survives Telegram being unreachable", async (t) => {
    t.mock.method(console, "error", () => undefined);
    await receive({ text: "/help" }, () => Promise.reject(new Error("ECONNRESET")));
});

test("the database pool survives a dropped idle connection", (t) => {
    t.mock.method(console, "error", () => undefined);
    pool.emit("error", new Error("terminated"), {} as any);
});

const msg = { message_id: 1, chat: { id: 1, type: "private" }, text: "hi" } as any;

test("a message is still queued when the status message can't be sent", async (t) => {
    t.mock.method(console, "error", () => undefined);
    const queued: any[] = [];
    const bot = { sendMessage: () => Promise.reject(new Error("ECONNRESET")) } as any;
    await withAssistantTurn(bot, msg, "text", { checkAccess: async () => null, enqueue: async (d) => void queued.push(d) });
    assert.equal(queued.length, 1);
    assert.equal(queued[0].statusMessageId, undefined);
});

test("a refused user is told why and nothing is queued", async () => {
    const sent: string[] = [];
    const queued: any[] = [];
    const bot = { sendMessage: async (_id: number, text: string) => void sent.push(text) } as any;
    await withAssistantTurn(bot, msg, "text", {
        checkAccess: async () => "No access",
        enqueue: async (d) => void queued.push(d),
    });
    assert.deepEqual(sent, ["No access"]);
    assert.deepEqual(queued, []);
});

test("when queueing fails the user is told and the status message removed", async (t) => {
    t.mock.method(console, "error", () => undefined);
    const sent: string[] = [];
    const deleted: number[] = [];
    const bot = {
        sendMessage: async (_id: number, text: string) => (sent.push(text), { message_id: 5 }),
        deleteMessage: async (_id: number, id: number) => void deleted.push(id),
    } as any;
    await withAssistantTurn(bot, msg, "text", {
        checkAccess: async () => null,
        enqueue: () => Promise.reject(new Error("redis down")),
    });
    assert.match(sent.at(-1)!, /Something went wrong/);
    assert.deepEqual(deleted, [5]);
});
