import type TelegramBot from "node-telegram-bot-api";
import type { Message } from "node-telegram-bot-api";
import { pool } from "../../db/pool.ts";
import { removeChatJobs } from "../../queue/turnQueue.ts";
import { threadOnlyOptions } from "./replyOptions.ts";

const START_TEXT =
    "Hi! I'm an AI assistant. Send me a message, a voice note, a photo or a document, and I'll answer. " +
    "I remember our conversation, so follow-up questions work. Send /help to see the commands.";

const HELP_TEXT = [
    "I'm a conversational assistant — just message me normally, and I'll remember our conversation.",
    "",
    "Commands:",
    "/reset — start a fresh conversation (earlier messages are kept but no longer used as context)",
    "/delete — permanently delete everything I've stored about our conversation",
    "/help — show this message",
].join("\n");

/**
 * Bumps the /reset watermark to the latest message instead of deleting
 * history — nothing after this point counts as context anymore, but it
 * stays in Postgres until the user sends /delete.
 */
export async function handleReset(bot: TelegramBot, msg: Message): Promise<void> {
    await pool.query(
        `UPDATE conversations
         SET active_from_message_id = (SELECT COALESCE(MAX(id), 0) FROM messages WHERE conversation_id = conversations.id),
             summary_text = NULL,
             summary_through_id = 0,
             summary_tokens = 0
         WHERE chat_id = $1 AND thread_id = $2`,
        [msg.chat.id, msg.message_thread_id ?? 0],
    );
    await bot.sendMessage(
        msg.chat.id,
        "Started a fresh conversation. Earlier messages are kept but won't be used as context anymore.",
        threadOnlyOptions(msg),
    );
}

export async function handleHelp(bot: TelegramBot, msg: Message): Promise<void> {
    await bot.sendMessage(msg.chat.id, HELP_TEXT, threadOnlyOptions(msg));
}

export async function handleStart(bot: TelegramBot, msg: Message): Promise<void> {
    await bot.sendMessage(msg.chat.id, START_TEXT, threadOnlyOptions(msg));
}

export async function handleUnknownCommand(bot: TelegramBot, msg: Message): Promise<void> {
    await bot.sendMessage(msg.chat.id, "I don't know that command. Send /help to see what I can do.", threadOnlyOptions(msg));
}

/**
 * Permanently removes what is stored for this chat. Messages, embeddings and
 * summaries go with their conversation through ON DELETE CASCADE; queued jobs
 * hold their own copy of the message, so those are removed from Redis first.
 */
export async function handleDelete(
    bot: TelegramBot,
    msg: Message,
    removeJobs: (chatId: number) => Promise<boolean> = removeChatJobs,
): Promise<void> {
    const reply = (text: string) => bot.sendMessage(msg.chat.id, text, threadOnlyOptions(msg));

    if (!/^\/delete(?:@\w+)?\s+confirm\s*$/i.test(msg.text ?? "")) {
        await reply(
            "This permanently deletes everything I've stored about our conversation, and can't be undone. " +
                "To go ahead, send: /delete confirm",
        );
        return;
    }
    // A turn in progress would save its message again right after the delete.
    if (!(await removeJobs(msg.chat.id))) {
        await reply("I'm still answering your last message. Please send /delete confirm again once I've replied.");
        return;
    }
    await pool.query("DELETE FROM conversations WHERE chat_id = $1", [msg.chat.id]);
    await reply("Everything I'd stored about our conversation is deleted. The messages in this Telegram chat are yours to clear.");
}
