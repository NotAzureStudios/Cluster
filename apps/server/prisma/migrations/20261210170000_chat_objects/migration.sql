-- Messages can carry any Cluster object (project, board, card, whiteboard, Library item, packet, person),
-- not only Library items: a JSON array of {"kind","id"}.
ALTER TABLE "ChatMessage" RENAME COLUMN "libraryItemIds" TO "objects";
UPDATE "ChatMessage" SET "objects" = COALESCE((SELECT json_agg(json_build_object('kind', 'library', 'id', value))::text FROM json_array_elements_text("objects"::json)), '[]') WHERE "objects" <> '[]';
