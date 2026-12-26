import fs from "node:fs";
import { extractText, getDocumentProxy } from "unpdf";

export interface DocumentSection {
    /** Null for formats without pages. */
    page: number | null;
    text: string;
}

function tidy(text: string): string {
    return text
        .replace(/\0/g, "") // Postgres can't store it
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

async function readPdf(bytes: Buffer): Promise<DocumentSection[]> {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text: pages } = await extractText(pdf, { mergePages: false });
    return pages.map((text, i) => ({ page: i + 1, text: tidy(text) }));
}

function readPlainText(bytes: Buffer): DocumentSection[] {
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return text.includes("\0") ? [] : [{ page: null, text: tidy(text) }];
    } catch {
        return []; // binary format
    }
}

/**
 * Reads the complete text of a PDF or any plain-text file, judged by content
 * rather than by extension. Returns [] when there is none to read: scanned
 * pages, Office files, damaged or password-protected PDFs. Never rejects.
 */
export async function readDocument(localPath: string): Promise<DocumentSection[]> {
    try {
        const bytes = await fs.promises.readFile(localPath);
        const sections = bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? await readPdf(bytes) : readPlainText(bytes);
        return sections.filter((section) => section.text !== "");
    } catch (error) {
        console.error("Failed to read the text of a document", error);
        return [];
    }
}
