const running = new Set<Promise<void>>();

/** Starts work a reply shouldn't wait for (embeddings, summaries), logging failures instead of throwing. */
export function runInBackground(description: string, task: Promise<unknown>): void {
    const tracked: Promise<void> = task
        .then(
            () => undefined,
            (error) => console.error(`Failed to ${description}`, error),
        )
        .finally(() => running.delete(tracked));
    running.add(tracked);
}

/** Resolves once all background work has finished — used on shutdown, before the database pool closes. */
export async function drainBackgroundTasks(): Promise<void> {
    while (running.size > 0) await Promise.all(running);
}
