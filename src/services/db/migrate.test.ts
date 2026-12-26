import { test } from "node:test";
import assert from "node:assert/strict";
import { setupTestApp } from "../../testing/testApp.ts";

const { db } = await setupTestApp(); // runs the migrations once
const { runMigrations } = await import("./migrate.ts");

test("running migrations again applies nothing", async () => {
    const before = await db.query("SELECT * FROM schema_migrations ORDER BY version");
    await runMigrations();
    assert.deepEqual((await db.query("SELECT * FROM schema_migrations ORDER BY version")).rows, before.rows);
    assert.ok(before.rows.length >= 2);
});

test("an applied migration whose file changed is rejected", async () => {
    await db.query("UPDATE schema_migrations SET checksum = 'different' WHERE version = '0001_init.sql'");
    await assert.rejects(runMigrations(), /already applied but its file has changed/);
});
