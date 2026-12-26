import type TelegramBot from "node-telegram-bot-api";
import { markdownToTelegramHtml } from "./markdownToTelegramHtml.ts";

/** Telegram's limit is 4096; the rest is room for the ``` lines added around a split code block. */
const MAX_CHUNK_LENGTH = 4000;

function splitIntoChunks(text: string, maxLength: number): string[] {
    const chunks: string[] = [];
    let rest = text;
    while (rest.length > maxLength) {
        const breakAt = rest.lastIndexOf("\n", maxLength);
        const cut = breakAt > maxLength * 0.5 ? breakAt : maxLength;
        chunks.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^\n/, "");
    }
    if (rest.length > 0) chunks.push(rest);
    return chunks;
}

/** Closes a code block cut off at the end of one chunk and reopens it in the next. */
function repairCodeBlocks(chunks: string[]): string[] {
    let openFence: string | null = null;
    return chunks.map((chunk) => {
        const prefix = openFence === null ? "" : `${openFence}\n`;
        for (const [fence] of chunk.matchAll(/^[ \t]*```[^\n`]*$/gm)) {
            openFence = openFence === null ? fence.trim().slice(0, 30) : null;
        }
        return prefix + chunk + (openFence === null ? "" : "\n```");
    });
}

/** Cuts a reply into pieces that each fit in one Telegram message and can be formatted on their own. */
export function splitReply(text: string): string[] {
    return repairCodeBlocks(splitIntoChunks(text, MAX_CHUNK_LENGTH));
}

/** True when Telegram understood the request but couldn't parse the formatting in it. */
export function isFormattingError(error: unknown): boolean {
    return String(error).includes("can't parse entities");
}

/**
 * Sends a reply, splitting it if it's over Telegram's length limit, and
 * falling back to the unformatted text if Telegram can't parse the
 * formatting — that shouldn't turn a good answer into an error message.
 * Any other failure is thrown: the message may have arrived, so sending it
 * again right away could duplicate it.
 */
export async function sendChunkedReply(
    bot: TelegramBot,
    chatId: number,
    text: string,
    options: TelegramBot.SendMessageOptions,
): Promise<void> {
    for (const chunk of splitReply(text)) {
        try {
            await bot.sendMessage(chatId, markdownToTelegramHtml(chunk), { ...options, parse_mode: "HTML" });
        } catch (error) {
            if (!isFormattingError(error)) throw error;
            await bot.sendMessage(chatId, chunk, { ...options, parse_mode: undefined });
        }
    }
}
