import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import { makePdf } from "../../testing/makePdf.ts";
import { setupTestApp } from "../../testing/testApp.ts";

const { openAi } = await setupTestApp();
const { processTurn, reportFailedTurn } = await import("./processTurn.ts");

let nextChatId = 1;

function fakeBot() {
    const sent: string[] = [];
    const deleted: number[] = [];
    const downloadDirs: string[] = [];
    const drafts: string[] = [];
    const bot = {
        sent,
        deleted,
        downloadDirs,
        drafts,
        fileContent: "data" as string | Buffer,
        _request: async (method: string, { form }: any) => {
            assert.equal(method, "sendMessageDraft");
            drafts.push(form.text);
        },
        sendMessage: async (_chatId: number, text: string) => {
            sent.push(text);
            return { message_id: 1 };
        },
        deleteMessage: async (_chatId: number, id: number) => void deleted.push(id),
        downloadFile: async (_fileId: string, dir: string) => {
            downloadDirs.push(dir);
            const file = path.join(dir, "file.bin");
            fs.writeFileSync(file, bot.fileContent);
            return file;
        },
    };
    return bot as typeof bot & any;
}

function job(kind: string, fields: object): any {
    return { kind, statusMessageId: 9, msg: { message_id: 1, chat: { id: nextChatId++, type: "private" }, ...fields } };
}

test("a text message gets one reply, even if the job runs twice", async () => {
    const bot = fakeBot();
    const data = job("text", { text: "hi" });
    await processTurn(bot, data);
    await processTurn(bot, data);
    assert.deepEqual(bot.sent, ["reply"]);
});

test("a reply Telegram refused is sent on the retry", async () => {
    const bot = fakeBot();
    const data = job("text", { text: "hi" });
    const send = bot.sendMessage;
    bot.sendMessage = async () => {
        throw new Error("ECONNRESET");
    };
    await assert.rejects(processTurn(bot, data), /ECONNRESET/);
    bot.sendMessage = send;
    await processTurn(bot, data);
    assert.deepEqual(bot.sent, ["reply"]);
});

test("a voice message is transcribed and its temp file removed", async () => {
    const bot = fakeBot();
    await processTurn(bot, job("voice", { voice: { file_id: "v" } }));
    assert.deepEqual(openAi.replyInputs.at(-1), [{ role: "user", content: "spoken words" }]);
    assert.equal(fs.existsSync(bot.downloadDirs[0]), false);
});

test("the reply is shown as a draft while it is written, then sent once", async () => {
    const bot = fakeBot();
    const order: string[] = [];
    const [request, send, remove] = [bot._request, bot.sendMessage, bot.deleteMessage];
    bot._request = async (...args: any[]) => (order.push("draft"), request(...args));
    bot.sendMessage = async (...args: [number, string]) => (order.push("reply"), send(...args));
    bot.deleteMessage = async (...args: [number, number]) => (order.push("remove status"), remove(...args));
    await processTurn(bot, job("text", { text: "hi" }));
    assert.deepEqual(order, ["draft", "remove status", "reply"]);
    assert.deepEqual(bot.sent, ["reply"]);
});

test("a failing draft doesn't affect the reply", async (t) => {
    t.mock.method(console, "error", () => undefined);
    const bot = fakeBot();
    bot._request = async () => {
        throw new Error("ETELEGRAM: 429 Too Many Requests");
    };
    await processTurn(bot, job("text", { text: "hi" }));
    assert.deepEqual(bot.sent, ["reply"]);
});

test("parts of a voice message without speech are left out", async (t) => {
    const transcribe = openAi.transcribe;
    t.after(() => (openAi.transcribe = transcribe));
    openAi.transcribe = async () => [
        { text: " Call me", no_speech_prob: 0.02 },
        { text: " Thanks for watching!", no_speech_prob: 0.9 },
        { text: " tomorrow.", no_speech_prob: 0.1 },
    ];
    await processTurn(fakeBot(), job("voice", { voice: { file_id: "v" } }));
    assert.deepEqual(openAi.replyInputs.at(-1), [{ role: "user", content: "Call me tomorrow." }]);
});

test("silent voice messages get an explanation instead of a model call", async (t) => {
    const transcribe = openAi.transcribe;
    t.after(() => (openAi.transcribe = transcribe));
    openAi.transcribe = async () => [{ text: "you", no_speech_prob: 0.94 }]; // what Whisper really returns for silence
    const bot = fakeBot();
    const modelCalls = openAi.replyInputs.length;
    await processTurn(bot, job("voice", { voice: { file_id: "v" } }));
    assert.match(bot.sent[0], /couldn't hear/);
    assert.equal(openAi.replyInputs.length, modelCalls);
});

test("a photo is sent to the model as an image with its caption", async () => {
    const bot = fakeBot();
    await processTurn(bot, job("photo", { photo: [{ file_id: "small" }, { file_id: "big" }], caption: "what's this?" }));
    assert.deepEqual(openAi.replyInputs.at(-1)[0].content, [
        { type: "input_image", detail: "auto", file_id: "file-1" },
        { type: "input_text", text: "what's this?" },
    ]);
    assert.equal(fs.existsSync(bot.downloadDirs[0]), false);
});

test("a document is sent to the model as a file with its name", async () => {
    await processTurn(fakeBot(), job("document", { document: { file_id: "d", file_name: "a.pdf" } }));
    const [file, prompt] = openAi.replyInputs.at(-1)[0].content;
    assert.deepEqual(file, { type: "input_file", file_id: "file-1" });
    assert.match(prompt.text, /Original file name: a\.pdf/);
});

test("a PDF sent to the bot can be searched in later questions", async () => {
    const bot = fakeBot();
    bot.fileContent = makePdf(["Nothing here", "The door code is 8846"]);
    const data = job("document", { document: { file_id: "d", file_name: "notice.pdf" } });
    await processTurn(bot, data);
    await processTurn(bot, { ...data, kind: "text", msg: { ...data.msg, message_id: 2, document: undefined, text: "door code?" } });
    assert.match(JSON.stringify(openAi.replyInputs.at(-1)), /notice\.pdf, page 2.*The door code is 8846/);
});

test("files over Telegram's 20 MB bot limit are refused without downloading", async () => {
    const bot = fakeBot();
    await processTurn(bot, job("document", { document: { file_id: "d", file_size: 21 * 1024 * 1024 } }));
    assert.match(bot.sent[0], /20 MB/);
    assert.equal(bot.downloadDirs.length, 0);
});

test("a failed download leaves no temp directory behind", async () => {
    const bot = fakeBot();
    bot.downloadFile = async (_id: string, dir: string) => {
        bot.downloadDirs.push(dir);
        throw new Error("download failed");
    };
    await assert.rejects(processTurn(bot, job("voice", { voice: { file_id: "v" } })), /download failed/);
    assert.equal(fs.existsSync(bot.downloadDirs[0]), false);
});

test("a file OpenAI can't read gets an explanation, not retries", async (t) => {
    const reply = openAi.reply;
    t.mock.method(console, "error", () => undefined);
    t.after(() => (openAi.reply = reply));
    openAi.reply = async () => {
        throw new OpenAI.BadRequestError(400, {}, "unsupported file", new Headers());
    };
    const bot = fakeBot();
    await processTurn(bot, job("document", { document: { file_id: "d", file_name: "a.zip" } }));
    assert.match(bot.sent[0], /couldn't read that file/);
});

test("when all retries are used up the user is told and the status message removed", async () => {
    const bot = fakeBot();
    await reportFailedTurn(bot, job("text", { text: "hi" }));
    assert.match(bot.sent[0], /Something went wrong/);
    assert.deepEqual(bot.deleted, [9]);
});
