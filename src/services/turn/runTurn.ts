import type { ResponseInputItem } from "openai/resources/responses/responses";
import { env } from "../../config/env.ts";
import { runInBackground } from "../backgroundTasks.ts";
import { pool } from "../db/pool.ts";
import { buildContext } from "../conversation/buildContext.ts";
import { estimateTokens } from "../conversation/estimateTokens.ts";
import { storeMessageEmbedding } from "../conversation/embeddings.ts";
import { recall } from "../conversation/recall.ts";
import { shouldSummarize, summarizeConversation } from "../conversation/summarize.ts";
import { findStoredTurn, insertMessage, loadSnapshot, updateMessageContent, upsertConversation } from "../conversation/store.ts";
import { storeDocument } from "../documents/passages.ts";
import { INSTRUCTIONS } from "../open-ai-api/constants.ts";
import { extractAttachmentText } from "../open-ai-api/extractAttachmentText.ts";
import { responseAssistantTurn, type OnPartialReply } from "../open-ai-api/responseAssistantTurn.ts";
import type { TurnInput, TurnResult } from "./types.ts";

/** Headroom reserved for the model's own reply, in tokens. */
const RESERVED_OUTPUT_TOKENS = 4_000;
/** Fraction of the remaining budget left unused, since token estimates are approximate. */
const SAFETY_MARGIN_RATIO = 0.1;

const instructionsTokens = estimateTokens(INSTRUCTIONS);

function buildNewUserItem(input: TurnInput): ResponseInputItem {
    if (!input.attachments || input.attachments.length === 0) {
        return { role: "user", content: input.promptText };
    }
    return {
        role: "user",
        content: [...input.attachments.map((attachment) => attachment.part), { type: "input_text", text: input.promptText }],
    };
}

async function releaseAttachments(input: TurnInput): Promise<void> {
    if (!input.attachments) return;
    await Promise.all(input.attachments.map((attachment) => attachment.release().catch(() => undefined)));
}

/** How much of a document's own text stands in for the condensed version until that is ready. */
const OPENING_CHARS = 12_000;

function withContent(input: TurnInput, content: string): string {
    return content === "" ? input.transcriptText : `${input.transcriptText}\n\nContent:\n${content}`;
}

/**
 * The attachments' content as text, or "" if that fails. The uploaded file is
 * deleted after the turn, so without this follow-up questions about it
 * couldn't be answered.
 */
async function describeAttachments(input: TurnInput): Promise<string> {
    if (!input.attachments?.length) return "";
    try {
        return await extractAttachmentText(input.attachments);
    } catch (error) {
        console.error("Failed to extract attachment text", error);
        return "";
    }
}

/** Failing here only limits later questions to the condensed text, so it doesn't fail the turn. */
async function storeDocumentIfAny(conversationId: number, messageId: number, input: TurnInput): Promise<void> {
    if (!input.document?.sections.length) return;
    try {
        await storeDocument(pool, { conversationId, messageId, document: input.document });
    } catch (error) {
        console.error("Failed to store a document for searching", error);
    }
}

/**
 * The single flow every handler (text, voice, photo, document) reduces to:
 * persist the user's turn, assemble context under the token budget, call the
 * model, persist the reply, and fold old history into the rolling summary
 * when it's grown enough to be worth it.
 *
 * Safe to retry at any point: a retry picks up from whatever the earlier
 * attempt managed to save.
 */
export async function runTurn(input: TurnInput, onPartialReply?: OnPartialReply): Promise<TurnResult> {
    let afterReply: (() => Promise<void>) | undefined;
    try {
        const turn = await runTurnOnce(input, onPartialReply);
        afterReply = turn.afterReply;
        return turn.result;
    } finally {
        if (afterReply) {
            runInBackground("condense a document", afterReply().finally(() => releaseAttachments(input)));
        } else {
            await releaseAttachments(input);
        }
    }
}

interface Turn {
    result: TurnResult;
    /** Work that still needs the attachments but shouldn't keep the user waiting. */
    afterReply?: () => Promise<void>;
}

async function runTurnOnce(input: TurnInput, onPartialReply?: OnPartialReply): Promise<Turn> {
    const conversation = await upsertConversation(pool, {
        chatId: input.chatId,
        threadId: input.threadId,
        chatType: input.chatType,
    });

    const insertedId = await insertMessage(pool, {
        conversationId: conversation.id,
        role: "user",
        content: input.transcriptText,
        sourceKind: input.sourceKind,
        mediaMeta: input.mediaMeta,
        telegramMessageId: input.telegramMessageId,
        telegramUserId: input.telegramUserId,
        tokenEstimate: estimateTokens(input.transcriptText),
    });

    let userMessageId: number;
    if (insertedId !== null) {
        userMessageId = insertedId;
    } else {
        const stored = await findStoredTurn(pool, {
            conversationId: conversation.id,
            telegramMessageId: input.telegramMessageId,
        });
        if (stored.reply) {
            return {
                result: {
                    conversationId: conversation.id,
                    replyText: stored.reply.content,
                    replyMessageId: stored.reply.id,
                    duplicate: stored.reply.delivered,
                },
            };
        }
        userMessageId = stored.userMessageId;
    }

    const snapshot = await loadSnapshot(pool, conversation, userMessageId);
    const recalled = await recall(pool, conversation, {
        queryText: input.promptText,
        beforeMessageId: userMessageId,
    });

    const newTurnTokens = estimateTokens(input.promptText);
    const availableTokens = Math.floor(
        (env.contextTokenBudget - RESERVED_OUTPUT_TOKENS - instructionsTokens - newTurnTokens) *
            (1 - SAFETY_MARGIN_RATIO),
    );

    const contextInput = buildContext(
        {
            summaryText: conversation.summaryText,
            summaryTokens: conversation.summaryTokens,
            retrieved: recalled.messages,
            passages: recalled.passages,
            window: snapshot.window,
            newUserItem: buildNewUserItem(input),
        },
        availableTokens,
    );

    // Condensing a long document can take over a minute. If its text could be read, later
    // questions can already search that, so only photos and scans are worth waiting for.
    const sections = input.attachments?.length ? (input.document?.sections ?? []) : [];
    const condenseLater = sections.length > 0;
    const opening = sections.map((section) => section.text).join("\n\n").slice(0, OPENING_CHARS);

    // Settled, not all: none of these may outlive the turn, because the uploaded file is deleted right after it.
    const [responseResult, rememberedResult] = await Promise.allSettled([
        responseAssistantTurn(contextInput, onPartialReply),
        condenseLater ? opening : describeAttachments(input),
        // Finished before the turn ends, so the very next question can already search it.
        storeDocumentIfAny(conversation.id, userMessageId, input),
    ]);
    if (responseResult.status === "rejected") throw responseResult.reason;
    if (rememberedResult.status === "rejected") throw rememberedResult.reason;
    const { text: replyText, usage } = responseResult.value;
    const rememberedText = withContent(input, rememberedResult.value);
    if (replyText.trim() === "") throw new Error("The model returned an empty reply");

    if (rememberedText !== input.transcriptText) {
        await updateMessageContent(pool, {
            messageId: userMessageId,
            content: rememberedText,
            tokenEstimate: estimateTokens(rememberedText),
        });
    }

    // Never null: only messages with a Telegram id can conflict.
    const replyMessageId = (await insertMessage(pool, {
        conversationId: conversation.id,
        role: "assistant",
        content: replyText,
        sourceKind: "text",
        phase: "final_answer",
        tokenEstimate: estimateTokens(replyText),
        model: env.openAiModel,
        usage: usage as unknown as Record<string, unknown>,
        replyToMessageId: userMessageId,
    }))!;

    const embed = (messageId: number, text: string) =>
        storeMessageEmbedding(pool, { messageId, conversationId: conversation.id, text });
    runInBackground(`embed message ${replyMessageId}`, embed(replyMessageId, replyText));
    if (!condenseLater) runInBackground(`embed message ${userMessageId}`, embed(userMessageId, rememberedText));

    const updatedWindow = [
        ...snapshot.window,
        {
            id: userMessageId,
            role: "user" as const,
            content: rememberedText,
            phase: null,
            tokenEstimate: estimateTokens(rememberedText),
        },
    ];
    if (shouldSummarize(updatedWindow)) {
        runInBackground(
            `summarize conversation ${conversation.id}`,
            summarizeConversation(pool, conversation, updatedWindow),
        );
    }

    const result = { conversationId: conversation.id, replyText, replyMessageId, duplicate: false };
    if (!condenseLater) return { result };
    return {
        result,
        afterReply: async () => {
            const condensed = withContent(input, (await describeAttachments(input)) || opening);
            await updateMessageContent(pool, {
                messageId: userMessageId,
                content: condensed,
                tokenEstimate: estimateTokens(condensed),
            });
            await embed(userMessageId, condensed);
        },
    };
}
