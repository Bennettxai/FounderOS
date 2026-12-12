import { app } from "electron";
import path from "path";

// Dev instances must not share userData with the installed app: the packaged
// app and `electron .` both resolve the productName profile dir
// (~/Library/Application Support/FounderOS), and the shared singleton lock +
// SQLite files make whichever launches second fail to load (app://
// ERR_FAILED). FOUNDEROS_USER_DATA_DIR picks the profile dir outright, in
// development and packaged (the Electron smoke test uses a temporary one).
// Runs as a side-effect import BEFORE any module touches app.getPath("userData").
const override = process.env.FOUNDEROS_USER_DATA_DIR?.trim();
if (override) {
  app.setPath("userData", path.resolve(override));
} else if (!app.isPackaged) {
  app.setPath("userData", path.join(app.getPath("appData"), "FounderOS-dev"));
}
