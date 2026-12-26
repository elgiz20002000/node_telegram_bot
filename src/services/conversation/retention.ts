import type { Pool } from "pg";
import { runInBackground } from "../backgroundTasks.ts";

const DAY_MS = 86_400_000;

/** Deletes conversations with no new message for `days` days; everything they contain goes with them. */
async function deleteInactiveConversations(pool: Pool, days: number): Promise<void> {
    const { rowCount } = await pool.query(
        "DELETE FROM conversations WHERE COALESCE(last_message_at, created_at) < now() - make_interval(days => $1)",
        [days],
    );
    if (rowCount) console.log(`Deleted ${rowCount} conversation(s) inactive for more than ${days} days`);
}

/**
 * Cleans up now and then once a day; 0 days disables it. Returns a function
 * that stops it. Several instances may run this at once: whichever comes
 * second simply finds nothing left to delete.
 */
export function startRetentionCleanup(pool: Pool, days: number): () => void {
    if (days === 0) return () => undefined;

    const cleanUp = () =>
        runInBackground("delete inactive conversations", deleteInactiveConversations(pool, days));
    cleanUp();
    const timer = setInterval(cleanUp, DAY_MS);
    return () => clearInterval(timer);
}
