import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  NestFastifyApplication,
} from "@nestjs/platform-fastify";
import helmet from "@fastify/helmet";
import { Logger } from "@nestjs/common";
import { AppModule } from "./app.module";
import { GLOBAL_PREFIX, listenTarget, PREFIX_EXCLUDE } from "./listen";

const logger = new Logger("Bootstrap");

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: true, bodyLimit: 1_048_576 }),
  );

  await app.register(helmet, {
    contentSecurityPolicy: false, // API-only server
    hsts: { maxAge: 31536000, includeSubDomains: true },
  });

  const corsOrigin = process.env["CORS_ORIGIN"];
  const isProduction = process.env["NODE_ENV"] === "production";

  app.enableCors({
    origin: corsOrigin ?? (isProduction ? false : "http://localhost:5173"),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-workspace-id",
      "x-internal-key",
      "x-acting-workspace",
      "x-fos-workspace",
      "x-request-id",
      "idempotency-key",
    ],
    credentials: true,
  });

  // Fix (2026-11-23): CINTEL registered a global class-validator pipe without
  // the class-validator package, so the app could not boot. No controller
  // uses class-validator DTOs; request bodies are validated with zod.

  app.setGlobalPrefix(GLOBAL_PREFIX, { exclude: PREFIX_EXCLUDE });

  const { host, port } = listenTarget();
  await app.listen(port, host);

  logger.log(`Content Lab running on http://${host}:${port}/api/v1 (internal API at /internal/v1)`);
}

bootstrap().catch((err: unknown) => {
  logger.error("Failed to start:", err);
  process.exit(1);
});
