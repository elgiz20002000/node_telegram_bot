import fs from "fs";
import os from "os";
import path from "path";
import type TelegramBot from "node-telegram-bot-api";
import { UserFacingError } from "./userFacingError.ts";

/** Telegram refuses to serve bots files larger than this. */
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;

export interface DownloadedFile {
    localPath: string;
    cleanup: () => Promise<void>;
}

/**
 * Downloads a Telegram file into a fresh per-download temp directory instead
 * of a shared `tmp-files`/`tmp-audio` folder under `process.cwd()` — that
 * directory is read-only or wiped on restart in most container runtimes,
 * and being shared across concurrent downloads is a collision surface.
 */
export async function downloadToTempDir(
    bot: TelegramBot,
    file: { file_id: string; file_size?: number },
): Promise<DownloadedFile> {
    if ((file.file_size ?? 0) > MAX_DOWNLOAD_BYTES) {
        throw new UserFacingError("That file is too big. Telegram only lets me open files up to 20 MB.");
    }
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "tgbot-"));
    const cleanup = () => fs.promises.rm(dir, { recursive: true, force: true });
    try {
        return { localPath: await bot.downloadFile(file.file_id, dir), cleanup };
    } catch (error) {
        await cleanup();
        throw error;
    }
}
