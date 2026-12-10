-- One icon format across Cluster: "icon:tabler:<name>" or "icon:simple-icons:<brand>".
-- Built-in marks ("glyph:…", "brand:…") and folder presets ("game", "note"…) become library icons.
CREATE TEMP TABLE "_icon_map" ("old" TEXT PRIMARY KEY, "new" TEXT NOT NULL);
INSERT INTO "_icon_map" VALUES
  ('glyph:project', 'icon:tabler:stack-2'), ('glyph:game', 'icon:tabler:device-gamepad-2'), ('glyph:code', 'icon:tabler:code'),
  ('glyph:video', 'icon:tabler:video'), ('glyph:image', 'icon:tabler:photo'), ('glyph:model', 'icon:tabler:cube'),
  ('glyph:folder', 'icon:tabler:folder'), ('glyph:library', 'icon:tabler:books'), ('glyph:work', 'icon:tabler:briefcase'),
  ('glyph:calendar', 'icon:tabler:calendar'), ('glyph:packet', 'icon:tabler:files'), ('glyph:grid', 'icon:tabler:layout-grid'),
  ('glyph:check', 'icon:tabler:check'), ('glyph:users', 'icon:tabler:users'),
  ('brand:discord', 'icon:simple-icons:discord'), ('brand:steam', 'icon:simple-icons:steam'), ('brand:epic', 'icon:simple-icons:epicgames'),
  ('brand:unreal', 'icon:simple-icons:unrealengine'), ('brand:blender', 'icon:simple-icons:blender'),
  ('brand:curseforge', 'icon:simple-icons:curseforge'), ('brand:minecraft', 'icon:simple-icons:minecraft'),
  ('folder', 'icon:tabler:folder'), ('game', 'icon:tabler:device-gamepad-2'), ('image', 'icon:tabler:photo'),
  ('video', 'icon:tabler:video'), ('model', 'icon:tabler:cube'), ('code', 'icon:tabler:code'), ('note', 'icon:tabler:notes'),
  ('archive', 'icon:tabler:archive'), ('star', 'icon:tabler:star'), ('palette', 'icon:tabler:palette'), ('text', 'icon:tabler:file-text');

UPDATE "Project" p SET "iconId" = m."new" FROM "_icon_map" m WHERE p."iconId" = m."old";
UPDATE "Department" d SET "iconId" = m."new" FROM "_icon_map" m WHERE d."iconId" = m."old";
UPDATE "LibraryCollection" l SET "icon" = m."new" FROM "_icon_map" m WHERE l."icon" = m."old";
UPDATE "ChatConversation" c SET "iconId" = m."new" FROM "_icon_map" m WHERE c."iconId" = m."old";
UPDATE "LibraryItem" i SET "metadata" = jsonb_set(i."metadata"::jsonb, '{folderIcon}', to_jsonb(m."new"))::text
  FROM "_icon_map" m
  WHERE i."type" = 'folder' AND i."metadata" LIKE '{%' AND i."metadata"::jsonb ->> 'folderIcon' = m."old";
DROP TABLE "_icon_map";
