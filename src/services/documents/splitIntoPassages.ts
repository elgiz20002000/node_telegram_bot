import type { DocumentSection } from "./readDocument.ts";

interface Options {
    maxLength?: number;
    /** Must be under half of `maxLength`. */
    overlap?: number;
}

/** The last `length` characters, starting at a whole word. */
function tail(text: string, length: number): string {
    if (text.length <= length) return text;
    return text.slice(-length - 1).replace(/^\S*\s+/, "").slice(-length);
}

/** Where to cut `text`: preferably after a line or sentence, else between words. */
function findCut(text: string, maxLength: number): number {
    const head = text.slice(0, maxLength);
    for (const boundary of [/[\s\S]*(?:\n|[.!?…]\s)/, /[\s\S]*\s/]) {
        const end = boundary.exec(head)?.[0].length ?? 0;
        if (end > maxLength / 2) return end;
    }
    return maxLength;
}

/**
 * Cuts a document into passages for searching. Each one starts with the end
 * of the one before, also across pages, so a statement that happens to sit
 * on a cut is still complete in one of them.
 */
export function splitIntoPassages(
    sections: DocumentSection[],
    { maxLength = 1_500, overlap = 200 }: Options = {},
): DocumentSection[] {
    const passages: DocumentSection[] = [];
    let previous = "";
    for (const { page, text } of sections) {
        let rest = previous ? `${tail(previous, overlap)} ${text}` : text;
        while (rest.length > maxLength) {
            const cut = findCut(rest, maxLength);
            const passage = rest.slice(0, cut).trim();
            passages.push({ page, text: passage });
            rest = `${tail(passage, overlap)} ${rest.slice(cut).trimStart()}`;
        }
        passages.push({ page, text: rest.trim() });
        previous = rest.trim();
    }
    return passages;
}
