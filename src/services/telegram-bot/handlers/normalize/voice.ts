import type TelegramBot from "node-telegram-bot-api";
import type { Message } from "node-telegram-bot-api";
import { transcriptionAudio } from "../../../open-ai-api/index.ts";
import { downloadToTempDir } from "../../downloadToTempDir.ts";
import { UserFacingError } from "../../userFacingError.ts";
import type { TurnInput } from "../../../turn/types.ts";

export async function normalizeVoice(bot: TelegramBot, msg: Message): Promise<TurnInput> {
    const { localPath, cleanup } = await downloadToTempDir(bot, msg.voice!);
    try {
        const spoken = await transcriptionAudio(localPath);
        const text = [spoken, msg.caption?.trim()].filter(Boolean).join("\n\n");
        if (text === "") throw new UserFacingError("I couldn't hear any words in that voice message. Please try again.");
        return {
            chatId: msg.chat.id,
            threadId: msg.message_thread_id ?? 0,
            telegramMessageId: msg.message_id,
            telegramUserId: msg.from?.id,
            chatType: msg.chat.type,
            sourceKind: "voice",
            transcriptText: text,
            promptText: text,
        };
    } finally {
        await cleanup();
    }
}
