import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makePdf } from "../../testing/makePdf.ts";
import { readDocument } from "./readDocument.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "read-document-"));
after(() => fs.rmSync(dir, { recursive: true }));

function read(content: string | Buffer) {
    const file = path.join(dir, "file");
    fs.writeFileSync(file, content);
    return readDocument(file);
}

test("a PDF is read page by page, skipping pages without text", async () => {
    assert.deepEqual(await read(makePdf(["First page", "", "Third page"])), [
        { page: 1, text: "First page" },
        { page: 3, text: "Third page" },
    ]);
});

test("a text file is one section, whatever its extension", async () => {
    assert.deepEqual(await read("ad,şəhər\nNigar,Bakı\n"), [{ page: null, text: "ad,şəhər\nNigar,Bakı" }]);
});

test("files without readable text give nothing", async (t) => {
    t.mock.method(console, "error", () => undefined);
    assert.deepEqual(await read(makePdf(["", ""])), []); // scanned pages
    assert.deepEqual(await read(Buffer.from([0x50, 0x4b, 3, 4, 0, 0xff, 0xfe])), []); // a zip, e.g. .docx
    assert.deepEqual(await read("%PDF-1.4 but broken"), []);
    assert.deepEqual(await read(""), []);
});
