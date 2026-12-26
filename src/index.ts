import { env } from "./config/env.ts";
import { drainBackgroundTasks } from "./services/backgroundTasks.ts";
import { startRetentionCleanup } from "./services/conversation/retention.ts";
import { runMigrations } from "./services/db/migrate.ts";
import { pool } from "./services/db/pool.ts";
import { redisConnection } from "./services/queue/redisConnection.ts";
import { closeTurnQueues } from "./services/queue/turnQueue.ts";
import { startTurnWorkers } from "./services/queue/turnWorker.ts";
import { createTelegramBot, startReceiving } from "./services/telegram-bot/index.ts";

await runMigrations();

const isReceiver = env.role === "all" || env.role === "receiver";
const isWorker = env.role === "all" || env.role === "worker";

const bot = createTelegramBot(isReceiver);

if (isReceiver) {
    startReceiving(bot);
}
const workers = isWorker ? startTurnWorkers(bot) : [];
const stopRetentionCleanup = isWorker ? startRetentionCleanup(pool, env.retentionDays) : () => undefined;

let shuttingDown = false;

/** Stops taking new work, lets replies in progress finish, then closes connections. A second signal exits at once. */
async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.log(`${signal} received, finishing current work…`);
    stopRetentionCleanup();
    try {
        if (isReceiver) await bot.stopPolling();
        await Promise.all(workers.map((worker) => worker.close()));
        await drainBackgroundTasks();
        await closeTurnQueues();
        redisConnection.disconnect();
        await pool.end();
        process.exit(0);
    } catch (error) {
        console.error("Shutdown failed", error);
        process.exit(1);
    }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

console.log(`Started with ROLE=${env.role} (receiving: ${isReceiver}, working: ${isWorker})`);
