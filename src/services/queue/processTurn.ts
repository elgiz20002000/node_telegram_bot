import OpenAI from "openai";
import type TelegramBot from "node-telegram-bot-api";
import { runInBackground } from "../backgroundTasks.ts";
import { markReplyDelivered } from "../conversation/store.ts";
import { pool } from "../db/pool.ts";
import { normalizeDocument } from "../telegram-bot/handlers/normalize/document.ts";
import { normalizePhoto } from "../telegram-bot/handlers/normalize/photo.ts";
import { normalizeText } from "../telegram-bot/handlers/normalize/text.ts";
import { normalizeVoice } from "../telegram-bot/handlers/normalize/voice.ts";
import { ASSISTANT_ERROR_MESSAGE, assistantReplyOptions, threadOnlyOptions } from "../telegram-bot/handlers/replyOptions.ts";
import { startReplyDraft } from "../telegram-bot/replyDraft.ts";
import { sendChunkedReply } from "../telegram-bot/sendChunkedReply.ts";
import { UserFacingError } from "../telegram-bot/userFacingError.ts";
import { runTurn } from "../turn/runTurn.ts";
import type { TurnInput, TurnResult } from "../turn/types.ts";
import type { TurnJobData } from "./turnQueue.ts";

/** The download/upload/transcribe work the receiver deliberately skips, done here instead. */
async function normalize(bot: TelegramBot, data: TurnJobData): Promise<TurnInput> {
    switch (data.kind) {
        case "text":
            return normalizeText(data.msg);
        case "voice":
            return normalizeVoice(bot, data.msg);
        case "document":
            return normalizeDocument(bot, data.msg);
        case "photo":
            return normalizePhoto(bot, data.msg);
        default:
            throw new Error(`Unknown turn kind: ${data.kind satisfies never}`);
    }
}

async function answer(bot: TelegramBot, data: TurnJobData): Promise<TurnResult> {
    const input = await normalize(bot, data);
    const draft = startReplyDraft(bot, data.msg, {
        // The draft shows that work is under way, so "One moment…" has done its job.
        onFirstShown: () => runInBackground("delete a status message", deleteStatusMessage(bot, data)),
    });
    try {
        return await runTurn(input, draft.update);
    } catch (error) {
        // OpenAI rejects a file it can't open with a 400, and would do so on every retry.
        if (input.attachments && error instanceof OpenAI.BadRequestError) {
            console.error("OpenAI rejected an attachment", error);
            throw new UserFacingError("Sorry, I couldn't read that file. Try another format, such as PDF or JPEG.");
        }
        throw error;
    } finally {
        await draft.finish();
    }
}

/** Handles one queued message end to end. Throwing means "try again"; runTurn makes that safe. */
export async function processTurn(bot: TelegramBot, data: TurnJobData): Promise<void> {
    let result: TurnResult;
    try {
        result = await answer(bot, data);
    } catch (error) {
        if (!(error instanceof UserFacingError)) throw error;
        await bot.sendMessage(data.msg.chat.id, error.message, threadOnlyOptions(data.msg));
        return;
    }
    if (result.duplicate) return;

    await sendChunkedReply(bot, data.msg.chat.id, result.replyText, assistantReplyOptions(data.msg));
    await markReplyDelivered(pool, result.replyMessageId);
}

export async function deleteStatusMessage(bot: TelegramBot, data: TurnJobData): Promise<void> {
    if (data.statusMessageId === undefined) return;
    await bot.deleteMessage(data.msg.chat.id, data.statusMessageId).catch(() => undefined);
}

/** Called once every attempt has failed. */
export async function reportFailedTurn(bot: TelegramBot, data: TurnJobData): Promise<void> {
    await bot
        .sendMessage(data.msg.chat.id, ASSISTANT_ERROR_MESSAGE, threadOnlyOptions(data.msg))
        .catch(() => undefined);
    await deleteStatusMessage(bot, data);
}
