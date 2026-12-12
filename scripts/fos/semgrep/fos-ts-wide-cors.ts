declare const app: { enableCors(o?: unknown): void };
declare const reply: { header(k: string, v: string): void };
declare const corsOrigin: string | undefined;
declare const isProduction: boolean;

// ruleid: fos-ts-wide-cors
app.enableCors();
// ruleid: fos-ts-wide-cors
app.enableCors({ origin: true, credentials: true });
// ruleid: fos-ts-wide-cors
reply.header("Access-Control-Allow-Origin", "*");
// ok: fos-ts-wide-cors
app.enableCors({ origin: corsOrigin ?? (isProduction ? false : "http://localhost:5173"), credentials: true });
