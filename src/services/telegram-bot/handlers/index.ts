import type TelegramBot from "node-telegram-bot-api";
import { registerDocumentHandler } from "./documentEventHandler.ts";
import { registerPhotoHandler } from "./photoEventHandler.ts";
import { registerTextHandler } from "./textEventHandler.ts";
import { registerUnsupportedHandler } from "./unsupportedEventHandler.ts";
import { registerVoiceHandler } from "./voiceEventHandler.ts";
import { withAssistantTurn, type StartTurn } from "./withAssistantTurn.ts";

export function registerTelegramEventHandlers(bot: TelegramBot, startTurn: StartTurn = withAssistantTurn): void {
    registerTextHandler(bot, startTurn);
    registerVoiceHandler(bot, startTurn);
    registerDocumentHandler(bot, startTurn);
    registerPhotoHandler(bot, startTurn);
    registerUnsupportedHandler(bot);
}
