import type TelegramBot from "node-telegram-bot-api";
import { threadOnlyOptions } from "./replyOptions.ts";

const UNSUPPORTED_TYPES = ["audio", "video", "video_note", "sticker", "animation", "location", "contact"] as const;

const UNSUPPORTED_MESSAGE = "I can't handle that kind of message yet. I understand text, voice messages, photos and documents.";

export function registerUnsupportedHandler(bot: TelegramBot): void {
    for (const type of UNSUPPORTED_TYPES) {
        bot.on(type, async (msg) => {
            if (msg.chat.type !== "private") return;
            await bot
                .sendMessage(msg.chat.id, UNSUPPORTED_MESSAGE, threadOnlyOptions(msg))
                .catch((error) => console.error("Failed to answer an unsupported message", error));
        });
    }
}
