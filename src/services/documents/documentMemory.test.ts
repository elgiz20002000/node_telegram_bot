import { test } from "node:test";
import assert from "node:assert/strict";
import { settle, setupTestApp } from "../../testing/testApp.ts";
import type { TurnInput } from "../turn/types.ts";

const { db, openAi } = await setupTestApp();
const { runTurn } = await import("../turn/runTurn.ts");
const { handleReset } = await import("../telegram-bot/handlers/commandsHandler.ts");

/** Texts about the same topic point the same way, all others are unrelated. */
const TOPICS = [/warranty/i, /penguin/i, /chapter/i];
openAi.embed = async (text) => {
    const topic = TOPICS.findIndex((pattern) => pattern.test(text));
    return Array.from({ length: 1536 }, (_, i) => (i === (topic === -1 ? 9 : topic) ? 1 : 0));
};

let nextChatId = 1;
let nextMessageId = 1;

function textTurn(chatId: number, text: string): TurnInput {
    return { chatId, threadId: 0, telegramMessageId: nextMessageId++, sourceKind: "text", transcriptText: text, promptText: text };
}

/** 60 pages; the one detail the tests ask about is on page 40. */
function manualTurn(chatId: number): TurnInput {
    const document = Array.from({ length: 60 }, (_, i) => ({ page: i + 1, text: `Chapter ${i + 1}. General remarks.` }));
    document[39]!.text = "The warranty lasts 27 months.";
    return {
        ...textTurn(chatId, "[attached document: manual.pdf]"),
        sourceKind: "document",
        attachments: [{ part: { type: "input_file", file_id: "f" }, release: async () => undefined }],
        document: { name: "manual.pdf", sections: document },
    };
}

const lastInput = () => JSON.stringify(openAi.replyInputs.at(-1));
const passageCount = async (chatId: number) =>
    (
        await db.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM document_passages p JOIN conversations c ON c.id = p.conversation_id WHERE c.chat_id = $1",
            [chatId],
        )
    ).rows[0]!.n;

test("a later question finds the detail deep inside a long document, with its source", async () => {
    const chatId = nextChatId++;
    await runTurn(manualTurn(chatId));
    await runTurn(textTurn(chatId, "How long is the warranty?"));
    assert.match(lastInput(), /manual\.pdf, page 40.*The warranty lasts 27 months/);
});

test("document text is never passed on with the authority of the developer", async () => {
    const chatId = nextChatId++;
    await runTurn(manualTurn(chatId));
    await runTurn(textTurn(chatId, "How long is the warranty?"));
    const item = openAi.replyInputs.at(-1).find((entry: any) => entry.content.includes("27 months"));
    assert.equal(item.role, "user");
});

test("questions unrelated to the document don't drag passages in", async () => {
    const chatId = nextChatId++;
    await runTurn(manualTurn(chatId));
    await runTurn(textTurn(chatId, "Tell me about penguins"));
    assert.doesNotMatch(lastInput(), /page \d+/);
});

test("other chats and conversations after /reset can't find the document", async () => {
    const chatId = nextChatId++;
    await runTurn(manualTurn(chatId));
    await runTurn(textTurn(nextChatId++, "How long is the warranty?"));
    assert.doesNotMatch(lastInput(), /27 months/);

    await handleReset({ sendMessage: async () => ({}) } as any, { chat: { id: chatId } } as any);
    await runTurn(textTurn(chatId, "How long is the warranty?"));
    assert.doesNotMatch(lastInput(), /27 months/);
});

test("a retry doesn't store the document twice", async (t) => {
    const chatId = nextChatId++;
    const reply = openAi.reply;
    t.after(() => (openAi.reply = reply));
    openAi.reply = async () => {
        await settle();
        throw new Error("503");
    };
    const turn = manualTurn(chatId);
    await assert.rejects(runTurn(turn), /503/);
    const stored = await passageCount(chatId);
    openAi.reply = reply;
    await runTurn(turn);
    assert.ok(stored >= 60);
    assert.equal(await passageCount(chatId), stored);
});

test("if the document can't be stored the user still gets a reply", async (t) => {
    const embed = openAi.embed;
    t.mock.method(console, "error", () => undefined);
    t.after(() => (openAi.embed = embed));
    openAi.embed = async () => {
        throw new Error("embeddings down");
    };
    assert.equal((await runTurn(manualTurn(nextChatId++))).replyText, "reply");
    await settle();
});

test("chats without documents or summaries don't pay for a search", async () => {
    const chatId = nextChatId++;
    await settle();
    openAi.embeddedTexts.length = 0;
    await runTurn(textTurn(chatId, "hello"));
    await settle();
    assert.deepEqual(openAi.embeddedTexts.toSorted(), ["hello", "reply"]); // only the two messages being saved
});

test("condensing a readable document doesn't hold up the reply, and its file is kept until that's done", async (t) => {
    const chatId = nextChatId++;
    const extract = openAi.extract;
    t.after(() => (openAi.extract = extract));
    let finishExtraction: (text: string) => void = () => undefined;
    openAi.extract = () => new Promise((resolve) => (finishExtraction = resolve));
    let released = false;
    const turn = manualTurn(chatId);
    turn.attachments![0]!.release = async () => void (released = true);

    assert.equal((await runTurn(turn)).replyText, "reply"); // would hang here if it waited
    await settle();
    assert.equal(released, false);

    await runTurn(textTurn(chatId, "Thanks"));
    assert.match(lastInput(), /Chapter 1\. General remarks/); // the opening stands in until then

    finishExtraction("CONDENSED MANUAL");
    await settle();
    assert.equal(released, true);
    await runTurn(textTurn(chatId, "Thanks again"));
    assert.match(lastInput(), /\[attached document: manual\.pdf\].*CONDENSED MANUAL/);
    assert.doesNotMatch(lastInput(), /Chapter 1\. General remarks/);
});
