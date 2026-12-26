export interface AccessConfig {
    /** Empty means everyone may use the bot. */
    allowedUserIds: readonly number[];
    /** 0 means unlimited. */
    dailyMessageLimit: number;
}

/** The two Redis commands needed here. Redis increments atomically, so a burst can't slip past the limit. */
export interface DailyCounter {
    incr(key: string): Promise<number>;
    expire(key: string, seconds: number): Promise<unknown>;
}

/** Longer than a day so a key always outlives the UTC day it counts, then cleans itself up. */
const COUNTER_TTL_SECONDS = 2 * 86_400;

/** Returns null when the user may send a message (and counts it), or the reason they may not. */
export async function checkAccess(
    userId: number,
    config: AccessConfig,
    counter: DailyCounter,
    now = new Date(),
): Promise<string | null> {
    if (config.allowedUserIds.length > 0 && !config.allowedUserIds.includes(userId)) {
        return "Sorry, this bot is private.";
    }
    if (config.dailyMessageLimit > 0) {
        const key = `daily-messages:${userId}:${now.toISOString().slice(0, 10)}`;
        const count = await counter.incr(key);
        await counter.expire(key, COUNTER_TTL_SECONDS);
        if (count > config.dailyMessageLimit) {
            return `You've reached the daily limit of ${config.dailyMessageLimit} messages. It resets at midnight UTC.`;
        }
    }
    return null;
}
