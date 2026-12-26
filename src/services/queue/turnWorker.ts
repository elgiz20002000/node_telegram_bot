import { Worker } from "bullmq";
import type TelegramBot from "node-telegram-bot-api";
import { env } from "../../config/env.ts";
import { runInBackground } from "../backgroundTasks.ts";
import { deleteStatusMessage, processTurn, reportFailedTurn } from "./processTurn.ts";
import { redisConnection } from "./redisConnection.ts";
import { turnQueueName, type TurnJobData } from "./turnQueue.ts";

/**
 * Starts one BullMQ Worker per shard, each with `concurrency: 1` so jobs on
 * that shard run one at a time. Throwing from the processor triggers
 * BullMQ's own retry/backoff; the user only hears about a failure once every
 * attempt has been exhausted (see the `failed` listener below) — a single
 * transient error just retries silently.
 */
export function startTurnWorkers(bot: TelegramBot): Worker<TurnJobData>[] {
    return Array.from({ length: env.queueShards }, (_, shard) => {
        const worker = new Worker<TurnJobData>(turnQueueName(shard), (job) => processTurn(bot, job.data), {
            connection: redisConnection,
            concurrency: 1,
        });

        worker.on("error", (error) => console.error(`Turn worker ${shard} error`, error));

        worker.on("completed", (job) => {
            runInBackground("delete a status message", deleteStatusMessage(bot, job.data));
        });

        worker.on("failed", (job, error) => {
            console.error("Turn job failed", job?.id, error);
            if (!job) return;

            const maxAttempts = job.opts.attempts ?? 1;
            if (job.attemptsMade < maxAttempts) return; // more retries coming — stay quiet

            runInBackground("report a failed turn", reportFailedTurn(bot, job.data));
        });

        return worker;
    });
}
