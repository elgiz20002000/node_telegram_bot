import { test } from "node:test";
import assert from "node:assert/strict";
import { settle, setupTestApp } from "../../../testing/testApp.ts";

const { db } = await setupTestApp({ SUMMARY_TRIGGER_MESSAGES: "4", SUMMARY_KEEP_RECENT: "2" });
const { runTurn } = await import("../../turn/runTurn.ts");
const { handleDelete } = await import("./commandsHandler.ts");

const TABLES = ["conversations", "messages", "message_embeddings", "conversation_summaries", "document_passages"];

async function rowCounts(): Promise<number[]> {
    return Promise.all(
        TABLES.map(async (table) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n),
    );
}

async function chatWithHistory(chatId: number): Promise<void> {
    for (let i = 1; i <= 4; i++) {
        const text = `message ${i}`;
        await runTurn({ chatId, threadId: 0, telegramMessageId: i, sourceKind: "text", transcriptText: text, promptText: text, document: { name: "a.txt", sections: [{ page: null, text }] } });
        await settle();
    }
}

async function send(chatId: number, text: string, removeJobs = async () => true): Promise<string> {
    const sent: string[] = [];
    const bot = { sendMessage: async (_id: number, reply: string) => void sent.push(reply) } as any;
    await handleDelete(bot, { chat: { id: chatId, type: "private" }, text } as any, removeJobs);
    assert.equal(sent.length, 1);
    return sent[0]!;
}

await chatWithHistory(1);
const oneChat = await rowCounts();
await chatWithHistory(2);
const bothChats = await rowCounts();

test("/delete alone only explains how to confirm", async () => {
    assert.match(await send(1, "/delete"), /\/delete confirm/);
    assert.deepEqual(await rowCounts(), bothChats);
});

test("nothing is deleted while a reply is still being written", async () => {
    assert.match(await send(1, "/delete confirm", async () => false), /still answering/);
    assert.deepEqual(await rowCounts(), bothChats);
});

test("/delete confirm removes everything stored for that chat and nothing else", async () => {
    assert.ok(oneChat.every((count) => count > 0));
    assert.match(await send(1, "/delete confirm"), /deleted/);
    assert.deepEqual(await rowCounts(), oneChat); // only chat 2 is left, with the same history
    assert.deepEqual((await db.query("SELECT chat_id::int FROM conversations")).rows, [{ chat_id: 2 }]);
});
