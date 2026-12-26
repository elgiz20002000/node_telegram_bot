-- The full text of documents, cut into passages small enough to search and
-- quote. Tied to the message the document arrived in, so /delete and the
-- retention cleanup remove them through the cascade.
CREATE TABLE document_passages (
    message_id      bigint NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    position        int NOT NULL,
    conversation_id bigint NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    document_name   text NOT NULL,
    page            int,
    content         text NOT NULL,
    embedding       vector(1536) NOT NULL,
    model           text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, position)
);

-- Deliberately no HNSW index: a search only ever covers one conversation, few
-- enough rows to compare exactly. An approximate index would first pick the
-- nearest passages of all users and only then filter, so it could miss some.
CREATE INDEX document_passages_conversation_idx ON document_passages (conversation_id, message_id);
