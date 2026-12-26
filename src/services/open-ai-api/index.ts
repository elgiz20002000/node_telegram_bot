import fs from "fs";
import { openAiApiClient } from "./openAiClient.ts";

export { openAiApiClient } from "./openAiClient.ts";
export { attachUploadedFile } from "./attachments.ts";
export { responseAssistantTurn } from "./responseAssistantTurn.ts";

/** Whisper's own cutoff for treating a segment as silence. */
const NO_SPEECH_THRESHOLD = 0.6;

/**
 * Returns the words spoken in an audio file, or "" if there are none.
 * Whisper invents text for silence ("you", "Thanks for watching!"), but also
 * reports how likely each segment is to contain no speech at all.
 */
export async function transcriptionAudio(audioPath: string): Promise<string> {
    const { text, segments } = await openAiApiClient.audio.transcriptions.create({
        file: fs.createReadStream(audioPath),
        model: "whisper-1",
        response_format: "verbose_json",
    });
    if (!segments) return text.trim();
    return segments
        .filter((segment) => segment.no_speech_prob <= NO_SPEECH_THRESHOLD)
        .map((segment) => segment.text)
        .join("")
        .trim();
}
