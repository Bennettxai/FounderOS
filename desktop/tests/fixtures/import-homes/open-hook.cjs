// Loaded with --require before anything else: records every file the
// process opens through fs (path and flags) into FOS_OPEN_LOG at exit.
// node:sqlite opens natively, so the recording guard lists those itself.
const fs = require("node:fs");
const log = [];
const WRITES = new Set(["writeFileSync", "writeFile", "appendFileSync", "createWriteStream"]);
const flagOf = (name, v) => {
  if (WRITES.has(name)) return "w";
  if (name !== "openSync" && name !== "open") return "r";
  return v === undefined || typeof v === "function" ? "r" : String(v);
};
const wrap = (name) => {
  const orig = fs[name];
  if (typeof orig !== "function") return;
  fs[name] = function (...args) {
    try {
      log.push({ fn: name, path: String(args[0]), flags: flagOf(name, args[1]) });
    } catch {}
    return orig.apply(this, args);
  };
};
// The child marks where the import starts; entries before it are the fixture's.
globalThis.__fosOpenLogMark = () => log.length;
for (const n of ["openSync", "open", "readFileSync", "readFile", "createReadStream", "writeFileSync", "writeFile", "appendFileSync", "createWriteStream"]) wrap(n);
const p = fs.promises;
for (const n of ["open", "readFile", "writeFile", "appendFile"]) {
  const orig = p[n];
  p[n] = function (...args) {
    log.push({ fn: `promises.${n}`, path: String(args[0]), flags: n === "writeFile" || n === "appendFile" ? "w" : typeof args[1] === "string" ? args[1] : "r" });
    return orig.apply(this, args);
  };
}
process.on("exit", () => {
  if (process.env.FOS_OPEN_LOG) require("node:fs").writeFileSync(process.env.FOS_OPEN_LOG, JSON.stringify(log));
});
