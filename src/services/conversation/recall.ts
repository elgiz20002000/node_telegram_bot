import type { Pool } from "pg";
import { hasDocuments, searchDocuments, type FoundPassage } from "../documents/passages.ts";
import { embedTexts, retrieveRelevantMessages, type RetrievedMessage } from "./embeddings.ts";
import type { ConversationRow } from "./types.ts";

export interface Recalled {
    messages: RetrievedMessage[];
    passages: FoundPassage[];
}

const NOTHING: Recalled = { messages: [], passages: [] };

/**
 * Searches what the model would otherwise not see: messages already folded
 * into the summary, and the full text of documents. This only enriches the
 * context, so a failure costs some recall rather than the whole reply.
 */
export async function recall(
    pool: Pool,
    conversation: ConversationRow,
    params: { queryText: string; beforeMessageId: number },
): Promise<Recalled> {
    try {
        const searchMessages = conversation.summaryThroughId > 0;
        const searchPassages = await hasDocuments(pool, conversation, params.beforeMessageId);
        if (!searchMessages && !searchPassages) return NOTHING;

        const [queryEmbedding] = await embedTexts([params.queryText]);
        const [messages, passages] = await Promise.all([
            searchMessages ? retrieveRelevantMessages(pool, conversation, queryEmbedding!) : [],
            searchPassages
                ? searchDocuments(pool, conversation, { queryEmbedding: queryEmbedding!, beforeMessageId: params.beforeMessageId })
                : [],
        ]);
        return { messages, passages };
    } catch (error) {
        console.error("Failed to search earlier messages and documents", error);
        return NOTHING;
    }
}
