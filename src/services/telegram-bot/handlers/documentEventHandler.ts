import type TelegramBot from "node-telegram-bot-api";
import type { StartTurn } from "./withAssistantTurn.ts";

export function registerDocumentHandler(bot: TelegramBot, startTurn: StartTurn): void {
    bot.on("document", async (msg) => {
        if (!msg.document) return;
        await startTurn(bot, msg, "document");
    });
}
