import { spawn, ChildProcess } from "child_process";
import path from "path";
import net from "net";
import http from "http";
import { app } from "electron";
import { existsSync, mkdirSync, readFileSync } from "fs";
import {
  loadOrCreateBootstrapKey,
  loadOrCreateConnectorKey,
} from "./credential-key";

// Manages the BUNDLED OptimalEngine (Elixir release) that ships inside the app,
// on a free local port with a per-user data directory, so it never collides
// with a developer's own engine on :4200.
//
// FounderOS reaches OE only through the Go backend, so the packaged app starts
// this engine with the local server (FOUNDEROS_ENABLE_LOCAL_BACKEND=1), or on
// its own with FOUNDEROS_BUNDLED_ENGINE=1 (see shouldStartBundledEngine). An
// external API brings its own engine.
//
// It always runs with OPTIMAL_AUTH_REQUIRED=true (SPEC §6.8), even on
// loopback, with a per-install bootstrap key that holds every scope (it
// creates workspaces and mints their scoped keys, like scripts/fos/dev.sh).
// start() refuses an engine that answers without a key.

export { shouldStartBundledEngine } from "./policy";

const PREFERRED_PORT = 4200;
const STARTUP_TIMEOUT = 45000;

export class EngineManager {
  private process: ChildProcess | null = null;
  private resourcesPath: string;
  private port = 0;
  private starting = false;
  private bootstrapKey = "";
  private lastError = "";

  constructor(resourcesPath: string) {
    this.resourcesPath = resourcesPath;
  }

  getPort(): number {
    return this.port;
  }

  getUrl(): string {
    return this.port ? `http://127.0.0.1:${this.port}` : "";
  }

  isRunning(): boolean {
    return this.process !== null && !this.process.killed;
  }

  isAvailable(): boolean {
    return existsSync(this.getBinaryPath());
  }

  // Why the last start() failed, for the status and the log.
  getLastError(): string {
    return this.lastError;
  }

  // What the local Go server needs to reach this engine. Empty until the
  // engine is healthy. Passed to that one process only, never put in
  // process.env (terminals and agents inherit process.env).
  getBackendEnv(): Record<string, string> {
    if (!this.isRunning() || !this.port || !this.bootstrapKey) return {};
    return {
      OPTIMAL_ENGINE_URL: this.getUrl(),
      OPTIMAL_AUTH_REQUIRED: "true",
      OPTIMAL_BOOTSTRAP_KEY: this.bootstrapKey,
      OPTIMAL_ENGINE_API_KEY: this.bootstrapKey,
    };
  }

  // Path to the bundled engine launcher (per-arch release under resources/engine).
  private getBinaryPath(): string {
    const platform = process.platform;
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const bin = platform === "win32" ? "optimal.bat" : "optimal";
    return path.join(
      this.resourcesPath,
      "engine",
      `${platform}-${arch}`,
      "bin",
      bin,
    );
  }

  // Find a free TCP port, preferring 4200 but stepping past a busy one (e.g. a
  // developer already running their own engine there).
  private async findPort(start = PREFERRED_PORT): Promise<number> {
    for (let p = start; p < start + 40; p++) {
      const free = await new Promise<boolean>((resolve) => {
        const srv = net.createServer();
        srv.once("error", () => resolve(false));
        srv.once("listening", () => srv.close(() => resolve(true)));
        srv.listen(p, "127.0.0.1");
      });
      if (free) return p;
    }
    return 0;
  }

  // Status code of GET /api/health, with or without the bootstrap key; 0
  // when nothing answers.
  private healthStatus(withKey: boolean): Promise<number> {
    return new Promise((resolve) => {
      const req = http.get(
        `${this.getUrl()}/api/health`,
        {
          timeout: 1500,
          headers: withKey
            ? { Authorization: `Bearer ${this.bootstrapKey}` }
            : {},
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", () => resolve(0));
      req.on("timeout", () => {
        req.destroy();
        resolve(0);
      });
    });
  }

  private async waitForHealthy(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.process) return false; // exited while starting
      if ((await this.healthStatus(true)) === 200) return true;
      await new Promise((r) => setTimeout(r, 800));
    }
    return false;
  }

  // Start the bundled engine. Non-fatal: on failure it returns false and
  // getLastError() says why.
  async start(): Promise<boolean> {
    if (this.isRunning() || this.starting) return true;
    this.starting = true;
    this.lastError = "";
    try {
      const binaryPath = this.getBinaryPath();
      if (!existsSync(binaryPath)) {
        this.lastError = `The bundled engine is not in this build (${binaryPath} is missing).`;
        console.warn(`[Engine] ${this.lastError}`);
        return false;
      }

      this.port = await this.findPort();
      if (!this.port) {
        this.lastError = "No free port from 4200 for the bundled engine.";
        console.warn(`[Engine] ${this.lastError}`);
        return false;
      }

      // Per-user, self-contained data directory (never a developer path).
      const dataDir = path.join(app.getPath("userData"), "optimal-engine");
      const workspaces = path.join(dataDir, "workspaces");
      const cache = path.join(dataDir, "cache");
      for (const d of [dataDir, workspaces, cache]) {
        mkdirSync(d, { recursive: true });
      }
      const connectorKey = loadOrCreateConnectorKey(
        dataDir,
        process.env.CONNECTOR_KEY,
      );
      this.bootstrapKey = loadOrCreateBootstrapKey(dataDir);

      // Feed the user's saved model connection into the engine. The engine's
      // embeddings/generation use Ollama (config.exs reads OLLAMA_HOST), so a
      // custom Ollama URL is applied here. Anthropic/OpenAI keys are persisted
      // for future engine provider support (the engine has no cloud LLM provider
      // yet), so they are exported as OPTIMAL_* hints without breaking startup.
      const modelEnv: Record<string, string> = {};
      try {
        const cfgPath = path.join(app.getPath("userData"), "model-config.json");
        if (existsSync(cfgPath)) {
          const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as {
            provider?: string;
            apiKey?: string;
            ollamaUrl?: string;
          };
          if (cfg.ollamaUrl) modelEnv.OLLAMA_HOST = cfg.ollamaUrl;
          if (cfg.provider === "anthropic" && cfg.apiKey)
            modelEnv.ANTHROPIC_API_KEY = cfg.apiKey;
          if (cfg.provider === "openai" && cfg.apiKey)
            modelEnv.OPENAI_API_KEY = cfg.apiKey;
        }
      } catch (e) {
        console.warn("[Engine] could not read model-config.json:", e);
      }

      console.log(`[Engine] starting bundled engine on :${this.port}`);
      this.process = spawn(binaryPath, ["start"], {
        env: {
          ...process.env,
          ...modelEnv,
          OPTIMAL_API_ENABLED: "true",
          OPTIMAL_API_PORT: String(this.port),
          OPTIMAL_API_INTERFACE: "127.0.0.1",
          OPTIMAL_ENGINE_DB: path.join(dataDir, "index.db"),
          OPTIMAL_ENGINE_ROOT: workspaces,
          OPTIMAL_ENGINE_CACHE: cache,
          OPTIMAL_KNOWLEDGE_BACKEND: "rocksdb",
          OPTIMAL_KNOWLEDGE_ROCKSDB_PATH: path.join(
            dataDir,
            "knowledge-rocksdb",
          ),
          CONNECTOR_KEY: connectorKey,
          RELEASE_TMP: dataDir,
          // Auth on, always (SPEC §6.8). The bootstrap key is the install key.
          OPTIMAL_AUTH_REQUIRED: "true",
          OPTIMAL_BOOTSTRAP_KEY: this.bootstrapKey,
          OPTIMAL_BOOTSTRAP_SCOPES: "*",
          OPTIMAL_BOOTSTRAP_WORKSPACES: "*",
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: false,
      });

      this.process.stdout?.on("data", (d) =>
        console.log(`[Engine] ${d.toString().trim()}`),
      );
      this.process.stderr?.on("data", (d) =>
        console.error(`[Engine:err] ${d.toString().trim()}`),
      );
      this.process.on("exit", (code) => {
        console.log(`[Engine] exited (${code})`);
        this.process = null;
        this.port = 0; // avoid getUrl() handing out a dead port after a crash
      });
      this.process.on("error", (err) => {
        console.error("[Engine] process error:", err);
        this.process = null;
        this.port = 0;
      });

      const healthy = await this.waitForHealthy(STARTUP_TIMEOUT);
      if (!healthy) {
        this.lastError = `The bundled engine did not answer with its key within ${STARTUP_TIMEOUT / 1000} s.`;
        console.warn(`[Engine] ${this.lastError}`);
        await this.stop();
        return false;
      }
      const anonymous = await this.healthStatus(false);
      if (anonymous !== 401) {
        this.lastError = `The bundled engine answered without a key (HTTP ${anonymous}): auth is off, so it was stopped.`;
        console.error(`[Engine] ${this.lastError}`);
        await this.stop();
        return false;
      }
      console.log(`[Engine] healthy at ${this.getUrl()} (auth on)`);
      return true;
    } catch (err) {
      this.lastError = `The bundled engine failed to start: ${err instanceof Error ? err.message : String(err)}`;
      console.error("[Engine] start failed (non-fatal):", err);
      return false;
    } finally {
      this.starting = false;
    }
  }

  async stop(): Promise<void> {
    if (!this.process) return;
    const binaryPath = this.getBinaryPath();
    try {
      // Graceful release stop, then hard kill as a fallback.
      if (existsSync(binaryPath)) {
        spawn(binaryPath, ["stop"], {
          env: { ...process.env, OPTIMAL_API_PORT: String(this.port) },
          stdio: "ignore",
        });
      }
    } catch {
      // ignore
    }
    try {
      this.process.kill();
    } catch {
      // ignore
    }
    this.process = null;
    this.port = 0;
  }
}
