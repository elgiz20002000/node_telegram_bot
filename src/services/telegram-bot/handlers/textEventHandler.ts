import type TelegramBot from "node-telegram-bot-api";
import type { Message } from "node-telegram-bot-api";
import { handleDelete, handleHelp, handleReset, handleStart, handleUnknownCommand } from "./commandsHandler.ts";
import { ASSISTANT_ERROR_MESSAGE, threadOnlyOptions } from "./replyOptions.ts";
import type { StartTurn } from "./withAssistantTurn.ts";

/** `/name`, optionally `@botname`, then the end or whitespace — so "/usr/bin" is ordinary text. */
const COMMAND = /^\/([a-z0-9_]+)(?:@\w+)?(?:\s|$)/i;

type CommandHandler = (bot: TelegramBot, msg: Message) => Promise<void>;

const COMMANDS = new Map<string, CommandHandler>([
    ["start", handleStart],
    ["help", handleHelp],
    ["reset", handleReset],
    ["delete", (bot, msg) => handleDelete(bot, msg)],
]);

export function registerTextHandler(bot: TelegramBot, startTurn: StartTurn): void {
    bot.on("text", async (msg) => {
        if (!msg.text || msg.chat.type !== "private") return;

        const command = COMMAND.exec(msg.text)?.[1]?.toLowerCase();
        if (command === undefined) {
            await startTurn(bot, msg, "text");
            return;
        }
        try {
            await (COMMANDS.get(command) ?? handleUnknownCommand)(bot, msg);
        } catch (error) {
            console.error(`Command /${command} failed`, error);
            await bot.sendMessage(msg.chat.id, ASSISTANT_ERROR_MESSAGE, threadOnlyOptions(msg)).catch(() => undefined);
        }
    });
}
