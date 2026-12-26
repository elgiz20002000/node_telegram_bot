import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { setupTestApp } from "../../testing/testApp.ts";

const { db, pool } = await setupTestApp();
const { startRetentionCleanup } = await import("./retention.ts");
const { drainBackgroundTasks } = await import("../backgroundTasks.ts");

const DAY_MS = 86_400_000;

async function addChat(chatId: number, idleDays: number): Promise<void> {
    await db.query(
        `WITH c AS (
             INSERT INTO conversations (chat_id, created_at, last_message_at)
             VALUES ($1, now() - interval '900 days', now() - make_interval(days => $2)) RETURNING id
         )
         INSERT INTO messages (conversation_id, role, content) SELECT id, 'user', 'hi' FROM c`,
        [chatId, idleDays],
    );
}

async function remainingChats(): Promise<number[]> {
    const { rows } = await db.query<{ chat_id: number }>(
        `SELECT chat_id::int FROM conversations c
         WHERE EXISTS (SELECT 1 FROM messages WHERE conversation_id = c.id) ORDER BY chat_id`,
    );
    return rows.map((row) => row.chat_id);
}

beforeEach(async () => {
    await db.query("DELETE FROM conversations");
});

test("only conversations idle for longer than the limit are deleted, messages included", async () => {
    await addChat(1, 366);
    await addChat(2, 364);
    const stop = startRetentionCleanup(pool, 365);
    await drainBackgroundTasks();
    stop();
    assert.deepEqual(await remainingChats(), [2]);
    assert.deepEqual((await db.query("SELECT count(*)::int AS n FROM messages")).rows, [{ n: 1 }]);
});

test("0 keeps everything", async () => {
    await addChat(1, 5000);
    const stop = startRetentionCleanup(pool, 0);
    await drainBackgroundTasks();
    stop();
    assert.deepEqual(await remainingChats(), [1]);
});

test("the cleanup repeats daily until stopped", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const stop = startRetentionCleanup(pool, 365);
    await drainBackgroundTasks();

    await addChat(1, 366);
    t.mock.timers.tick(DAY_MS);
    await drainBackgroundTasks();
    assert.deepEqual(await remainingChats(), []);

    stop();
    await addChat(2, 366);
    t.mock.timers.tick(DAY_MS);
    await drainBackgroundTasks();
    assert.deepEqual(await remainingChats(), [2]);
});
