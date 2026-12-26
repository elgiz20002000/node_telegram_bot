import type { ResponseInputItem, ResponseUsage } from "openai/resources/responses/responses";
import { env } from "../../config/env.ts";
import { INSTRUCTIONS } from "./constants.ts";
import { openAiApiClient } from "./openAiClient.ts";

/** Receives the whole reply so far each time the model adds to it. */
export type OnPartialReply = (textSoFar: string) => void;

/**
 * Runs one Responses API call for an already-assembled conversation `input`
 * array. The reply is streamed: `onPartialReply` sees it grow, and the
 * promise resolves with the finished text.
 */
export async function responseAssistantTurn(
    input: ResponseInputItem[],
    onPartialReply?: OnPartialReply,
): Promise<{ text: string; usage: ResponseUsage | undefined }> {
    const events = await openAiApiClient.responses.create({
        model: env.openAiModel,
        instructions: INSTRUCTIONS,
        input,
        stream: true,
    });

    let text = "";
    for await (const event of events) {
        switch (event.type) {
            case "response.output_text.delta":
                text += event.delta;
                onPartialReply?.(text);
                break;
            case "response.completed":
            case "response.incomplete": // hit the output limit: what there is of the reply is still useful
                return { text, usage: event.response.usage };
            case "response.failed":
                throw new Error(`The model failed to reply: ${event.response.error?.message ?? "unknown reason"}`);
        }
    }
    throw new Error("The reply ended before it was complete");
}
