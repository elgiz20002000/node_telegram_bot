import { test } from "node:test";
import assert from "node:assert/strict";
import { splitIntoPassages } from "./splitIntoPassages.ts";

const options = { maxLength: 100, overlap: 20 };

test("short text stays whole", () => {
    assert.deepEqual(splitIntoPassages([{ page: 1, text: "Hello there." }], options), [{ page: 1, text: "Hello there." }]);
});

test("long text is cut between sentences, every sentence stays whole somewhere", () => {
    const sentences = Array.from({ length: 30 }, (_, i) => `Sentence number ${i} is here.`);
    const passages = splitIntoPassages([{ page: 1, text: sentences.join(" ") }], options);
    assert.ok(passages.length > 5);
    assert.ok(passages.every((passage) => passage.text.length <= 100));
    for (const sentence of sentences) {
        assert.ok(passages.some((passage) => passage.text.includes(sentence)), sentence);
    }
});

test("a passage repeats the end of the previous page, so text across a page break isn't cut apart", () => {
    const passages = splitIntoPassages(
        [
            { page: 1, text: "Some introduction. The door code" },
            { page: 2, text: "is 8846." },
        ],
        options,
    );
    assert.deepEqual(passages.map((passage) => passage.page), [1, 2]);
    assert.match(passages[1]!.text, /The door code\s+is 8846\./);
});

test("text without any break is still split without losing any", () => {
    const passages = splitIntoPassages([{ page: null, text: "x".repeat(250) }], options);
    assert.ok(passages.every((passage) => passage.text.length <= 100));
    assert.ok(passages.reduce((sum, passage) => sum + passage.text.length, 0) >= 250);
});
