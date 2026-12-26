import type TelegramBot from "node-telegram-bot-api";
import type { Message } from "node-telegram-bot-api";
import { env } from "../../../config/env.ts";
import type { SourceKind } from "../../conversation/types.ts";
import { redisConnection } from "../../queue/redisConnection.ts";
import { enqueueTurn, type TurnJobData } from "../../queue/turnQueue.ts";
import { checkAccess } from "../access.ts";
import { ASSISTANT_ERROR_MESSAGE, ASSISTANT_WORKING_STATUS_MESSAGE, threadOnlyOptions } from "./replyOptions.ts";

export type StartTurn = (bot: TelegramBot, msg: Message, kind: SourceKind) => Promise<void>;

interface Dependencies {
    /** Resolves to the reason this message is refused, or null when it's allowed. */
    checkAccess: (msg: Message) => Promise<string | null>;
    enqueue: (data: TurnJobData) => Promise<void>;
}

const defaults: Dependencies = {
    // In a private chat the chat id is the user's id.
    checkAccess: (msg) => checkAccess(msg.from?.id ?? msg.chat.id, env, redisConnection),
    enqueue: enqueueTurn,
};

/**
 * The receiver-side flow shared by every input type: private chats only,
 * a status message while the job waits its turn, then hand off to the
 * queue and return. The actual download/model call happens later, in
 * whichever worker owns this chat's shard (see turnWorker.ts) — this is
 * what lets a Telegram update be acknowledged in milliseconds instead of
 * however long the model call takes.
 *
 * Never rejects: the bot library ignores the returned promise, so a
 * rejection here would take the whole process down.
 */
export async function withAssistantTurn(
    bot: TelegramBot,
    msg: Message,
    kind: SourceKind,
    { checkAccess, enqueue }: Dependencies = defaults,
): Promise<void> {
    if (msg.chat.type !== "private") return;

    const ctx = threadOnlyOptions(msg);
    let statusMessageId: number | undefined;
    try {
        const refusal = await checkAccess(msg);
        if (refusal !== null) {
            await bot.sendMessage(msg.chat.id, refusal, ctx);
            return;
        }
        // Only cosmetic, so failing to show it shouldn't cost the user their answer.
        statusMessageId = await bot.sendMessage(msg.chat.id, ASSISTANT_WORKING_STATUS_MESSAGE, ctx).then(
            (status) => status.message_id,
            (error) => {
                console.error("Failed to send the status message", error);
                return undefined;
            },
        );
        await enqueue({ kind, msg, statusMessageId });
    } catch (error) {
        console.error(error);
        await bot.sendMessage(msg.chat.id, ASSISTANT_ERROR_MESSAGE, ctx).catch(() => undefined);
        if (statusMessageId !== undefined) {
            await bot.deleteMessage(msg.chat.id, statusMessageId).catch(() => undefined);
        }
    }
}
