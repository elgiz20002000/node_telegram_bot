import { test } from "node:test";
import assert from "node:assert/strict";
import { settle, setupTestApp } from "../../testing/testApp.ts";
import type { TurnInput } from "./types.ts";

const { db, pool, openAi } = await setupTestApp({ SUMMARY_TRIGGER_MESSAGES: "4", SUMMARY_KEEP_RECENT: "2" });
const { runTurn } = await import("./runTurn.ts");
const { handleReset } = await import("../telegram-bot/handlers/commandsHandler.ts");

const silentBot = { sendMessage: async () => ({}) } as any;
let nextChatId = 1;

function textTurn(chatId: number, telegramMessageId: number, text: string): TurnInput {
    return { chatId, threadId: 0, telegramMessageId, sourceKind: "text", transcriptText: text, promptText: text };
}

const reset = (chatId: number) => handleReset(silentBot, { chat: { id: chatId } } as any);
const lastInput = () => JSON.stringify(openAi.replyInputs.at(-1));

test("the new message is sent to the model exactly once", async () => {
    await runTurn(textTurn(nextChatId++, 1, "hello"));
    assert.deepEqual(openAi.replyInputs.at(-1), [{ role: "user", content: "hello" }]);
});

test("a follow-up sees the earlier exchange", async () => {
    const chatId = nextChatId++;
    await runTurn(textTurn(chatId, 1, "first"));
    await runTurn(textTurn(chatId, 2, "second"));
    assert.deepEqual(
        openAi.replyInputs.at(-1).map((item: any) => `${item.role}: ${item.content}`),
        ["user: first", "assistant: reply", "user: second"],
    );
});

test("a retry after a failed model call still produces a reply", async (t) => {
    const chatId = nextChatId++;
    const reply = openAi.reply;
    t.after(() => (openAi.reply = reply));
    openAi.reply = async () => {
        throw new Error("503");
    };
    await assert.rejects(runTurn(textTurn(chatId, 1, "question")), /503/);

    openAi.reply = async () => "answer";
    const retried = await runTurn(textTurn(chatId, 1, "question"));

    assert.equal(retried.duplicate, false);
    assert.equal(retried.replyText, "answer");
    assert.deepEqual(openAi.replyInputs.at(-1), [{ role: "user", content: "question" }]);
});

test("a retry after a failed send returns the saved reply without calling the model again", async () => {
    const chatId = nextChatId++;
    const first = await runTurn(textTurn(chatId, 1, "question"));
    const modelCalls = openAi.replyInputs.length;

    const retried = await runTurn(textTurn(chatId, 1, "question"));

    assert.equal(retried.duplicate, false);
    assert.equal(retried.replyText, first.replyText);
    assert.equal(openAi.replyInputs.length, modelCalls);
});

test("a message whose reply was delivered is a duplicate", async () => {
    const { markReplyDelivered } = await import("../conversation/store.ts");
    const chatId = nextChatId++;
    const first = await runTurn(textTurn(chatId, 1, "question"));
    await markReplyDelivered(pool, first.replyMessageId!);

    assert.equal((await runTurn(textTurn(chatId, 1, "question"))).duplicate, true);
});

test("an empty model reply fails the turn so it is retried", async (t) => {
    const reply = openAi.reply;
    t.after(() => (openAi.reply = reply));
    openAi.reply = async () => "  ";
    await assert.rejects(runTurn(textTurn(nextChatId++, 1, "question")), /empty reply/);
});

test("long conversations are folded into a summary that later turns receive", async () => {
    const chatId = nextChatId++;
    for (let i = 1; i <= 5; i++) {
        await runTurn(textTurn(chatId, i, `message ${i}`));
        await settle();
    }
    assert.match(lastInput(), /Summary of earlier conversation:\\nSUMMARY/);
});

test("a failing semantic search does not fail the turn", async (t) => {
    const chatId = nextChatId++;
    for (let i = 1; i <= 4; i++) {
        await runTurn(textTurn(chatId, i, `message ${i}`));
        await settle();
    }
    const embed = openAi.embed;
    t.mock.method(console, "error", () => undefined);
    t.after(() => (openAi.embed = embed));
    openAi.embed = async () => {
        throw new Error("embeddings down");
    };
    assert.equal((await runTurn(textTurn(chatId, 5, "still there?"))).replyText, "reply");
    await settle();
});

test("messages from before /reset never come back through semantic search", async () => {
    const chatId = nextChatId++;
    await runTurn(textTurn(chatId, 1, "SECRET"));
    await settle();
    await reset(chatId);
    for (let i = 2; i <= 7; i++) {
        await runTurn(textTurn(chatId, i, `message ${i}`));
        await settle();
    }
    assert.match(lastInput(), /Possibly relevant earlier messages/);
    assert.doesNotMatch(lastInput(), /SECRET/);
});

test("a summary that finishes after /reset is discarded", async (t) => {
    const chatId = nextChatId++;
    const summarize = openAi.summarize;
    t.after(() => (openAi.summarize = summarize));
    let finishSummary: (() => void) | undefined;
    openAi.summarize = async () => {
        await new Promise<void>((resolve) => (finishSummary = resolve));
        return "OLD SUMMARY";
    };
    for (let i = 1; !finishSummary && i < 10; i++) {
        await runTurn(textTurn(chatId, i, `message ${i}`));
        await settle();
    }
    await reset(chatId);
    finishSummary!();
    await settle();

    const { rows } = await db.query("SELECT summary_text FROM conversations WHERE chat_id = $1", [chatId]);
    assert.deepEqual(rows, [{ summary_text: null }]);
});

function documentTurn(chatId: number, telegramMessageId: number): TurnInput {
    return {
        ...textTurn(chatId, telegramMessageId, "[attached document: report.pdf]"),
        sourceKind: "document",
        promptText: "What is this?",
        attachments: [
            {
                part: { type: "input_file", file_id: "file-1" },
                release: async () => void openAi.deletedFiles.push("file-1"),
            },
        ],
    };
}

test("a later turn can see what an earlier document said", async (t) => {
    const chatId = nextChatId++;
    const extract = openAi.extract;
    t.after(() => (openAi.extract = extract));
    openAi.extract = async () => "Revenue was 42 million";
    await runTurn(documentTurn(chatId, 1));
    await settle();
    await runTurn(textTurn(chatId, 2, "what was the revenue?"));

    assert.match(lastInput(), /\[attached document: report\.pdf\].*Revenue was 42 million/);
    assert.ok(openAi.embeddedTexts.some((text) => text.includes("Revenue was 42 million")));
});

test("the uploaded file is deleted only after both the reply and the extraction finished", async (t) => {
    const extract = openAi.extract;
    t.after(() => (openAi.extract = extract));
    openAi.deletedFiles.length = 0;
    let deletedDuringExtraction = -1;
    openAi.extract = async () => {
        await settle();
        deletedDuringExtraction = openAi.deletedFiles.length;
        return "text";
    };
    await runTurn(documentTurn(nextChatId++, 1));
    assert.equal(deletedDuringExtraction, 0);
    assert.deepEqual(openAi.deletedFiles, ["file-1"]);
});

test("a failed extraction still answers the user", async (t) => {
    const extract = openAi.extract;
    t.mock.method(console, "error", () => undefined);
    t.after(() => (openAi.extract = extract));
    openAi.extract = async () => {
        throw new Error("extraction down");
    };
    assert.equal((await runTurn(documentTurn(nextChatId++, 1))).replyText, "reply");
});

test("the reply is passed on as it grows", async (t) => {
    const reply = openAi.reply;
    t.after(() => (openAi.reply = reply));
    openAi.reply = async () => "one two three";
    const partials: string[] = [];
    const result = await runTurn(textTurn(nextChatId++, 1, "count"), (text) => partials.push(text));
    assert.deepEqual(partials, ["one ", "one two ", "one two three"]);
    assert.equal(result.replyText, "one two three");
});

test("a reply cut off halfway is not saved, and the retry gives the whole one", async (t) => {
    const chatId = nextChatId++;
    const reply = openAi.reply;
    t.after(() => Object.assign(openAi, { reply, failMidReply: null }));
    openAi.reply = async () => "one two three four";
    openAi.failMidReply = new Error("connection lost");
    await assert.rejects(runTurn(textTurn(chatId, 1, "count")), /connection lost/);
    openAi.failMidReply = null;
    assert.equal((await runTurn(textTurn(chatId, 1, "count"))).replyText, "one two three four");
});
