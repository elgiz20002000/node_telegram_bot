-- Links each assistant reply to the user message it answers and records when
-- Telegram accepted it. Without this a retried job can't tell "already
-- answered" apart from "saved, but the model call or the send then failed".
ALTER TABLE messages
    ADD COLUMN reply_to_message_id bigint REFERENCES messages(id) ON DELETE CASCADE,
    ADD COLUMN delivered_at timestamptz;

CREATE UNIQUE INDEX messages_reply_to_uniq ON messages (reply_to_message_id)
    WHERE reply_to_message_id IS NOT NULL;
