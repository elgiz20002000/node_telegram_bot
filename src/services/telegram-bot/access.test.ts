import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAccess } from "./access.ts";

function fakeCounter() {
    const counts = new Map<string, number>();
    const expiries = new Map<string, number>();
    return {
        expiries,
        incr: async (key: string) => {
            counts.set(key, (counts.get(key) ?? 0) + 1);
            return counts.get(key)!;
        },
        expire: async (key: string, seconds: number) => expiries.set(key, seconds),
    };
}

const day1 = new Date("2026-01-01T12:00:00Z");
const day2 = new Date("2026-01-02T12:00:00Z");

test("with nothing configured everyone is allowed", async () => {
    assert.equal(await checkAccess(1, { allowedUserIds: [], dailyMessageLimit: 0 }, fakeCounter()), null);
});

test("only listed users are allowed when a list is set", async () => {
    const config = { allowedUserIds: [1], dailyMessageLimit: 0 };
    assert.equal(await checkAccess(1, config, fakeCounter()), null);
    assert.match((await checkAccess(2, config, fakeCounter()))!, /private/);
});

test("the daily limit applies per user and resets the next day", async () => {
    const config = { allowedUserIds: [], dailyMessageLimit: 2 };
    const counter = fakeCounter();
    assert.equal(await checkAccess(1, config, counter, day1), null);
    assert.equal(await checkAccess(1, config, counter, day1), null);
    assert.match((await checkAccess(1, config, counter, day1))!, /limit of 2/);
    assert.equal(await checkAccess(2, config, counter, day1), null);
    assert.equal(await checkAccess(1, config, counter, day2), null);
    assert.ok([...counter.expiries.values()].every((seconds) => seconds >= 86_400));
});
