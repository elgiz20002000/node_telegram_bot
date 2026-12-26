import type { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";

/** Marks a summary call, as opposed to a normal reply. */
const SUMMARY_INSTRUCTIONS = /^Summarize/;
/** Marks a call that turns an attachment into text for later turns. */
const EXTRACT_INSTRUCTIONS = /^Extract/;

export interface FakeOpenAi {
    /** `input` of every reply request, in order. */
    replyInputs: any[];
    reply: (request: any) => Promise<string>;
    summarize: (request: any) => Promise<string>;
    extract: (request: any) => Promise<string>;
    transcribe: () => Promise<{ text: string; no_speech_prob: number }[]>;
    /** Throws this after half of a streamed reply, like a dropped connection. */
    failMidReply: Error | null;
    embed: (text: string) => Promise<number[]>;
    deletedFiles: string[];
    /** Text of every embedding request, in order. */
    embeddedTexts: string[];
}

export function fakeVector(value = 0.1): number[] {
    return Array.from({ length: 1536 }, () => value);
}

/**
 * Runs the real app code against an in-process Postgres (PGlite, with
 * pgvector) and a stubbed OpenAI client, so tests need neither Docker nor
 * network. Each test file is its own process, so this never leaks between files.
 * Import app modules dynamically *after* calling this: env.ts reads
 * process.env once, at import time.
 */
export async function setupTestApp(envOverrides: Record<string, string> = {}) {
    Object.assign(process.env, {
        TELEGRAM_BOT_TOKEN: "test",
        OPENAI_API_KEY: "test",
        DATABASE_URL: "postgres://unused@127.0.0.1:1/unused",
        ...envOverrides,
    });

    const db = new PGlite({ extensions: { vector } });
    // Like `pg`: no parameters means the simple protocol, which allows several statements.
    const query = async (sql: string, params?: unknown[]) => {
        if (params) {
            const result = await db.query(sql, params);
            return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
        }
        const results = await db.exec(sql);
        const last = results.at(-1);
        return { rows: last?.rows ?? [], rowCount: last?.affectedRows ?? 0 };
    };

    const { pool } = await import("../services/db/pool.ts");
    Object.assign(pool, { query, connect: async () => ({ query, release: () => undefined }) });

    const { runMigrations } = await import("../services/db/migrate.ts");
    await runMigrations();

    const openAi: FakeOpenAi = {
        replyInputs: [],
        reply: async () => "reply",
        summarize: async () => "SUMMARY",
        extract: async () => "EXTRACTED",
        transcribe: async () => [{ text: " spoken words", no_speech_prob: 0.01 }],
        failMidReply: null,
        embed: async () => fakeVector(),
        deletedFiles: [],
        embeddedTexts: [],
    };
    const { openAiApiClient } = await import("../services/open-ai-api/openAiClient.ts");
    Object.assign(openAiApiClient.responses, {
        create: async (request: any) => {
            if (SUMMARY_INSTRUCTIONS.test(request.instructions)) {
                return { output_text: await openAi.summarize(request), usage: {} };
            }
            if (EXTRACT_INSTRUCTIONS.test(request.instructions)) {
                return { output_text: await openAi.extract(request), usage: {} };
            }
            openAi.replyInputs.push(request.input);
            return streamReply(await openAi.reply(request), openAi);
        },
    });
    Object.assign(openAiApiClient.embeddings, {
        create: async (request: any) => {
            const texts: string[] = [request.input].flat();
            openAi.embeddedTexts.push(...texts);
            return { data: await Promise.all(texts.map(async (text) => ({ embedding: await openAi.embed(text) }))) };
        },
    });
    Object.assign(openAiApiClient.audio.transcriptions, {
        create: async () => {
            const segments = await openAi.transcribe();
            return { text: segments.map((segment) => segment.text).join(""), segments };
        },
    });
    Object.assign(openAiApiClient.files, {
        create: async () => ({ id: "file-1" }),
        delete: async (id: string) => {
            openAi.deletedFiles.push(id);
        },
    });

    return { db, pool: pool as Pool, openAi };
}

/** The event sequence the Responses API sends with `stream: true`, one delta per word. */
async function* streamReply(text: string, openAi: FakeOpenAi) {
    const deltas = text.split(/(?<=\s)/);
    for (const [i, delta] of deltas.entries()) {
        if (openAi.failMidReply && i >= deltas.length / 2) throw openAi.failMidReply;
        yield { type: "response.output_text.delta", delta };
    }
    yield { type: "response.completed", response: { usage: { output_tokens: deltas.length } } };
}

/** Lets fire-and-forget work (embeddings, summaries) finish. */
export async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 100));
}
