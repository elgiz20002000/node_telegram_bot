import type { Pool } from "pg";
import { env } from "../../config/env.ts";
import { embedTexts } from "../conversation/embeddings.ts";
import { toPgVector } from "../conversation/toPgVector.ts";
import type { ConversationRow } from "../conversation/types.ts";
import type { DocumentSection } from "./readDocument.ts";
import { splitIntoPassages } from "./splitIntoPassages.ts";

/** Roughly 1,000 pages. Beyond that only the beginning is searchable. */
const MAX_PASSAGES = 2_000;
const BATCH_SIZE = 100;
const SEARCH_LIMIT = 6;
/**
 * Cosine distance above which a passage counts as unrelated. Measured with
 * text-embedding-3-small on a 215-page manual: questions about it found passages
 * at 0.51-0.70, small talk at 0.73 and up. Re-measure when changing the model.
 */
const MAX_DISTANCE = 0.75;

export interface DocumentText {
    name: string;
    sections: DocumentSection[];
}

export interface FoundPassage {
    documentName: string;
    page: number | null;
    content: string;
}

/** Stores a document so later questions can search it. Safe to repeat for the same message. */
export async function storeDocument(
    pool: Pool,
    params: { conversationId: number; messageId: number; document: DocumentText },
): Promise<void> {
    const all = splitIntoPassages(params.document.sections);
    const passages = all.slice(0, MAX_PASSAGES);
    if (all.length > passages.length) {
        console.warn(`Document of message ${params.messageId} is too long: storing ${passages.length} of ${all.length} passages`);
    }

    const { rows } = await pool.query("SELECT count(*)::int AS stored FROM document_passages WHERE message_id = $1", [
        params.messageId,
    ]);
    if (rows[0].stored === passages.length) return; // an earlier attempt got this far

    for (let start = 0; start < passages.length; start += BATCH_SIZE) {
        const batch = passages.slice(start, start + BATCH_SIZE);
        const embeddings = await embedTexts(batch.map((passage) => passage.text));
        await pool.query(
            `INSERT INTO document_passages
                 (message_id, conversation_id, document_name, model, position, page, content, embedding)
             SELECT $1, $2, $3, $4, p.position, p.page, p.content, p.embedding::vector
             FROM unnest($5::int[], $6::int[], $7::text[], $8::text[]) AS p(position, page, content, embedding)
             ON CONFLICT DO NOTHING`,
            [
                params.messageId,
                params.conversationId,
                params.document.name,
                env.openAiEmbeddingModel,
                batch.map((_, i) => start + i),
                batch.map((passage) => passage.page),
                batch.map((passage) => passage.text),
                embeddings.map(toPgVector),
            ],
        );
    }
}

/** Whether the conversation, since its last /reset, has documents worth searching. */
export async function hasDocuments(pool: Pool, conversation: ConversationRow, beforeMessageId: number): Promise<boolean> {
    const { rows } = await pool.query(
        `SELECT EXISTS (
             SELECT 1 FROM document_passages WHERE conversation_id = $1 AND message_id > $2 AND message_id < $3
         ) AS found`,
        [conversation.id, conversation.activeFromMessageId, beforeMessageId],
    );
    return rows[0].found;
}

export async function searchDocuments(
    pool: Pool,
    conversation: ConversationRow,
    params: { queryEmbedding: number[]; beforeMessageId: number },
): Promise<FoundPassage[]> {
    const { rows } = await pool.query(
        `SELECT document_name, page, content
         FROM document_passages
         WHERE conversation_id = $1 AND message_id > $2 AND message_id < $3 AND embedding <=> $4::vector < $5
         ORDER BY embedding <=> $4::vector
         LIMIT $6`,
        [
            conversation.id,
            conversation.activeFromMessageId,
            params.beforeMessageId,
            toPgVector(params.queryEmbedding),
            MAX_DISTANCE,
            SEARCH_LIMIT,
        ],
    );
    return rows.map((row: any) => ({ documentName: row.document_name, page: row.page, content: row.content }));
}
