import type TelegramBot from "node-telegram-bot-api";
import type { StartTurn } from "./withAssistantTurn.ts";

export function registerVoiceHandler(bot: TelegramBot, startTurn: StartTurn): void {
    bot.on("voice", async (msg) => {
        if (!msg.voice) return;
        await startTurn(bot, msg, "voice");
    });
}
