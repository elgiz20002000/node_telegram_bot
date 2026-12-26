import { test } from "node:test";
import assert from "node:assert/strict";

let imports = 0;

/** env.ts reads process.env at import, so each case needs a fresh copy of the module. */
async function loadEnv(retentionDays?: string) {
    Object.assign(process.env, { TELEGRAM_BOT_TOKEN: "x", OPENAI_API_KEY: "x", DATABASE_URL: "x" });
    delete process.env.RETENTION_DAYS;
    if (retentionDays !== undefined) process.env.RETENTION_DAYS = retentionDays;
    const url = new URL(`./env.ts?copy=${imports++}`, import.meta.url).href;
    return ((await import(url)) as typeof import("./env.ts")).env;
}

test("conversations are kept for a year unless configured otherwise", async () => {
    assert.equal((await loadEnv()).retentionDays, 365);
    assert.equal((await loadEnv("30")).retentionDays, 30);
    assert.equal((await loadEnv("0")).retentionDays, 0);
});

test("a number with trailing text or a negative one is rejected instead of being guessed at", async () => {
    for (const value of ["1y", "12 months", "1.5", "-1"]) {
        await assert.rejects(loadEnv(value), /RETENTION_DAYS must be/, value);
    }
});
