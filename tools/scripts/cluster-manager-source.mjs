// The Server Manager is one program in several files; checks read them together.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const managerSource = ["launcher_ui_windows.go", "manager_window_windows.go", "manager_actions_windows.go", "manager_settings_windows.go", "manager_draw_windows.go", "manager_status.go", "manager_update.go", "manager_outside_windows.go"]
  .map((file) => readFileSync(path.join(root, "apps/server-launcher-go", file), "utf8")).join("\n");
