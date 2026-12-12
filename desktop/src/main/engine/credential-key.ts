import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const CONNECTOR_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

function validateConnectorKey(value: string, source: string): string {
  const key = value.trim();
  if (!CONNECTOR_KEY_PATTERN.test(key)) {
    throw new Error(`Invalid connector key in ${source}`);
  }
  return key;
}

export function loadOrCreateConnectorKey(
  dataDir: string,
  configuredKey?: string,
): string {
  if (configuredKey?.trim()) {
    return validateConnectorKey(configuredKey, "CONNECTOR_KEY");
  }

  mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, "connector_key");

  try {
    const key = validateConnectorKey(readFileSync(keyPath, "utf8"), keyPath);
    if (process.platform !== "win32") chmodSync(keyPath, 0o600);
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const generated = randomBytes(32).toString("hex");

  try {
    writeFileSync(keyPath, `${generated}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const key = validateConnectorKey(readFileSync(keyPath, "utf8"), keyPath);
    if (process.platform !== "win32") chmodSync(keyPath, 0o600);
    return key;
  }
}

// The bundled engine runs with OPTIMAL_AUTH_REQUIRED=true (SPEC §6.8), so it
// needs a first key: OPTIMAL_BOOTSTRAP_KEY, which the engine registers at boot
// (optimal-engine/lib/optimal_engine/auth/bootstrap.ex). One per install,
// generated once, kept beside the engine's data with mode 600, never logged.
const BOOTSTRAP_KEY_PATTERN = /^oe_[0-9a-f]{24}_[0-9a-f]{48}$/;

export function loadOrCreateBootstrapKey(dataDir: string): string {
  mkdirSync(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, "bootstrap_key");
  const read = (): string => {
    const key = readFileSync(keyPath, "utf8").trim();
    if (!BOOTSTRAP_KEY_PATTERN.test(key)) {
      throw new Error(`Invalid engine bootstrap key in ${keyPath}`);
    }
    if (process.platform !== "win32") chmodSync(keyPath, 0o600);
    return key;
  };
  try {
    return read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const generated = `oe_${randomBytes(12).toString("hex")}_${randomBytes(24).toString("hex")}`;
  try {
    writeFileSync(keyPath, `${generated}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return read();
  }
}
