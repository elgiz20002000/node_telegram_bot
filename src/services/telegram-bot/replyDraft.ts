import { setTimeout as sleep } from "node:timers/promises";
import type TelegramBot from "node-telegram-bot-api";
import type { Message } from "node-telegram-bot-api";
import { markdownToTelegramHtml } from "./markdownToTelegramHtml.ts";
import { isFormattingError, splitReply } from "./sendChunkedReply.ts";

export interface ReplyDraft {
    /** Shows this as the reply so far. Returns at once; the newest text is sent when the next draft is due. */
    update(textSoFar: string): void;
    /** Stops, and waits for a draft on its way so it can't arrive after the finished reply. Never rejects. */
    finish(): Promise<void>;
}

interface Options {
    /** Pause between drafts. The model writes far faster than Telegram accepts requests. */
    intervalMs?: number;
    finishTimeoutMs?: number;
    onFirstShown?: () => void;
}

/** The library has no method for this yet, so this uses the request function its own methods are built on. */
function sendMessageDraft(bot: TelegramBot, form: Record<string, unknown>): Promise<unknown> {
    const { _request } = bot as unknown as {
        _request: (method: string, options: { form: Record<string, unknown> }) => Promise<unknown>;
    };
    return _request.call(bot, "sendMessageDraft", { form });
}

/**
 * Shows a reply while the model is still writing it. Telegram displays a
 * draft as a temporary preview that disappears when the real message is
 * sent, so drafts are only ever cosmetic: on any error they simply stop.
 */
export function startReplyDraft(
    bot: TelegramBot,
    msg: Message,
    { intervalMs = 500, finishTimeoutMs = 3_000, onFirstShown }: Options = {},
): ReplyDraft {
    const stopped = new AbortController();
    let latest = "";
    let shown = "";
    let sending: Promise<void> | undefined;

    async function show(text: string): Promise<void> {
        const form = {
            chat_id: msg.chat.id,
            ...(msg.message_thread_id === undefined ? {} : { message_thread_id: msg.message_thread_id }),
            // Drafts with the same id are animated into each other. Any non-zero number works.
            draft_id: msg.message_id,
        };
        const chunk = splitReply(text).at(-1)!;
        try {
            await sendMessageDraft(bot, { ...form, text: markdownToTelegramHtml(chunk), parse_mode: "HTML" });
        } catch (error) {
            if (!isFormattingError(error)) throw error;
            await sendMessageDraft(bot, { ...form, text: chunk });
        }
    }

    async function sendUntilCaughtUp(): Promise<void> {
        try {
            while (!stopped.signal.aborted && latest !== shown) {
                const text = latest;
                await show(text);
                if (shown === "") onFirstShown?.();
                shown = text;
                await sleep(intervalMs, undefined, { signal: stopped.signal }).catch(() => undefined);
            }
        } catch (error) {
            stopped.abort();
            console.error("Stopped showing the reply as it is written", error);
        }
        sending = undefined;
    }

    return {
        update(textSoFar) {
            if (stopped.signal.aborted || textSoFar.trim() === "") return;
            latest = textSoFar;
            sending ??= sendUntilCaughtUp();
        },
        async finish() {
            stopped.abort();
            if (!sending) return;
            const timeout = new AbortController();
            await Promise.race([
                sending,
                sleep(finishTimeoutMs, undefined, { signal: timeout.signal }).catch(() => undefined),
            ]);
            timeout.abort();
        },
    };
}
