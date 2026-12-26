import type TelegramBot from "node-telegram-bot-api";
import type { StartTurn } from "./withAssistantTurn.ts";

export function registerPhotoHandler(bot: TelegramBot, startTurn: StartTurn): void {
    bot.on("photo", async (msg) => {
        if (!msg.photo?.length) return;
        await startTurn(bot, msg, "photo");
    });
}
