import { spawn, ChildProcess } from "child_process";
import fs from "fs";
import path from "path";
import { app } from "electron";
import {
  lastLogLine,
  readDotenvValue,
  sidecarBinaryPath,
  sidecarEnabled,
  sidecarEnv,
  sidecarPreflight,
  sidecarWorkDir,
  type BackendMode,
  type BackendState,
  type BackendStatus,
} from "./sidecar";

// The FounderOS API (Go backend) at FOUNDEROS_API_URL (see api-url.ts).
//
// - external (the default, and always in development): the API runs as its
//   own process (make fos-dev, or a hosted server); this class only checks it
//   answers.
// - sidecar (packaged, FOUNDEROS_ENABLE_LOCAL_BACKEND=1): this class starts
//   the bundled binary on the API URL's port. It needs Postgres; see
//   sidecar.ts for the decision and the checks.
//
// getStatus() always says which, and why when it is not ready.
const HEALTH_CHECK_INTERVAL = 5000;
const STARTUP_TIMEOUT = 30000;

export class BackendManager {
  private process: ChildProcess | null = null;
  private resourcesPath: string;
  private apiUrl: string;
  private port: number;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private isStarting = false;
  private restartCount = 0;
  private maxRestarts = 3;
  private state: BackendState = "idle";
  private reason: string | undefined;
  private engineEnv: () => Record<string, string>;

  constructor(
    resourcesPath: string,
    apiUrl: string,
    engineEnv: () => Record<string, string> = () => ({}),
  ) {
    this.resourcesPath = resourcesPath;
    this.apiUrl = apiUrl;
    this.engineEnv = engineEnv;
    const parsed = new URL(apiUrl);
    this.port = Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
  }

  getUrl(): string {
    return this.apiUrl;
  }

  getPort(): number {
    return this.port;
  }

  getMode(): BackendMode {
    return sidecarEnabled(process.env, app.isPackaged) ? "sidecar" : "external";
  }

  isRunning(): boolean {
    return this.process !== null && !this.process.killed;
  }

  getStatus(): BackendStatus {
    return {
      mode: this.getMode(),
      state: this.state,
      url: this.apiUrl,
      port: this.port,
      running: this.isRunning(),
      ...(this.reason ? { reason: this.reason } : {}),
    };
  }

  private setState(state: BackendState, reason?: string): void {
    this.state = state;
    this.reason = reason;
  }

  private async checkHealth(): Promise<boolean> {
    try {
      const res = await fetch(`${this.getUrl()}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      return res.status === 200;
    } catch {
      return false;
    }
  }

  private async waitForHealthy(timeout: number): Promise<boolean> {
    const startTime = Date.now();
    while (Date.now() - startTime < timeout) {
      if (!this.process) return false; // exited during startup
      if (await this.checkHealth()) return true;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return false;
  }

  /**
   * Check the external API, or start the local server. Throws with the
   * reason when it is not ready; getStatus() keeps the same reason.
   */
  async start(): Promise<void> {
    if (this.isStarting || this.isRunning()) return;
    this.isStarting = true;
    try {
      if (this.getMode() === "external") {
        this.setState("starting");
        if (await this.checkHealth()) {
          this.setState("ready");
          console.log(`Using the FounderOS API at ${this.getUrl()}`);
          return;
        }
        this.setState(
          "unreachable",
          `Nothing answers at ${this.getUrl()}/health. Start the FounderOS server (make fos-dev) or set FOUNDEROS_API_URL.`,
        );
        throw new Error(this.reason);
      }
      await this.startSidecar();
    } finally {
      this.isStarting = false;
    }
  }

  private async startSidecar(): Promise<void> {
    this.setState("starting");
    if (await this.checkHealth()) {
      // Something already serves the API URL; use it rather than collide.
      this.setState("ready");
      console.log(`A FounderOS API already answers at ${this.getUrl()}; not starting the local server`);
      return;
    }

    const binaryPath = sidecarBinaryPath(this.resourcesPath);
    const workDir = sidecarWorkDir(app.getPath("userData"));
    fs.mkdirSync(workDir, { recursive: true });
    const databaseUrl =
      process.env.DATABASE_URL?.trim() ||
      readDotenvValue(path.join(workDir, ".env"), "DATABASE_URL");

    const blocked = await sidecarPreflight({ binaryPath, databaseUrl });
    if (blocked) {
      this.setState("failed", blocked);
      throw new Error(blocked);
    }

    console.log(`Starting the local FounderOS server: ${binaryPath}`);
    const output: string[] = [];
    const keep = (data: Buffer) => {
      for (const line of data.toString().split("\n")) if (line.trim()) output.push(line);
      if (output.length > 50) output.splice(0, output.length - 50);
    };
    const child = spawn(binaryPath, [], {
      cwd: workDir,
      env: sidecarEnv(process.env, {
        port: this.port,
        databaseUrl: databaseUrl as string,
        engine: this.engineEnv(),
      }),
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
    });
    this.process = child;
    child.stdout?.on("data", (data: Buffer) => {
      keep(data);
      console.log(`[Backend] ${data.toString().trim()}`);
    });
    child.stderr?.on("data", (data: Buffer) => {
      keep(data);
      console.error(`[Backend Error] ${data.toString().trim()}`);
    });
    let exitCode: number | null = null;
    child.on("exit", (code, signal) => {
      console.log(`Backend exited with code ${code}, signal ${signal}`);
      exitCode = code;
      const wasReady = this.state === "ready";
      this.process = null;
      if (!wasReady) return; // startup failures are reported by startSidecar
      if (code !== 0 && this.restartCount < this.maxRestarts) {
        this.restartCount++;
        this.setState("starting", `The local FounderOS server stopped (exit code ${code}); restarting, attempt ${this.restartCount} of ${this.maxRestarts}.`);
        setTimeout(() => {
          this.start().catch((error) => console.error("Backend restart failed:", error));
        }, 1000);
      } else {
        this.setState(
          code === 0 ? "stopped" : "failed",
          code === 0 ? undefined : `The local FounderOS server stopped (exit code ${code}): ${lastLogLine(output) ?? "no output"}`,
        );
      }
    });
    child.on("error", (error) => {
      console.error("Backend process error:", error);
      output.push(String(error));
      this.process = null;
    });

    const healthy = await this.waitForHealthy(STARTUP_TIMEOUT);
    if (!healthy) {
      const why = this.process
        ? `The local FounderOS server did not answer at ${this.getUrl()}/health within ${STARTUP_TIMEOUT / 1000} s.`
        : `The local FounderOS server stopped while starting (exit code ${exitCode ?? "unknown"}): ${lastLogLine(output) ?? "no output"}`;
      await this.stop();
      this.setState("failed", why);
      throw new Error(why);
    }
    console.log("Backend is healthy and ready");
    this.setState("ready");
    this.restartCount = 0;
    this.startHealthMonitoring();
  }

  async stop(): Promise<void> {
    this.stopHealthMonitoring();
    if (!this.process) return;
    console.log("Stopping backend...");
    const child = this.process;
    if (child.exitCode !== null || child.signalCode !== null) {
      this.process = null;
      return;
    }
    return new Promise((resolve) => {
      const killTimeout = setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
      }, 5000);
      child.once("exit", () => {
        clearTimeout(killTimeout);
        this.process = null;
        if (this.state === "ready") this.setState("stopped");
        console.log("Backend stopped");
        resolve();
      });
      child.kill("SIGTERM");
    });
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  private startHealthMonitoring(): void {
    this.healthCheckTimer = setInterval(async () => {
      const isHealthy = await this.checkHealth();
      if (!isHealthy && this.process) {
        console.warn("Backend health check failed");
      }
    }, HEALTH_CHECK_INTERVAL);
  }

  private stopHealthMonitoring(): void {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
  }
}
