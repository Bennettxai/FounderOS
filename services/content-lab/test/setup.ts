/**
 * Global test setup for CINTEL backend.
 *
 * Provides mock factories for Supabase, pg-boss, Gemini, and env stubs.
 * All tests import helpers from here to ensure consistent mocking.
 */
import { vi, beforeEach, afterEach } from "vitest";

// ─── Environment Variables ────────────────────────────────────────────────────

process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key-123";
process.env.SUPABASE_ANON_KEY = "test-anon-key-456";
process.env.GEMINI_API_KEY = "test-gemini-key-789";
process.env.APIFY_API_TOKEN = "test-apify-token-abc";
process.env.RSSHUB_BASE_URL = "http://localhost:1200";
process.env.PORT = "3001";
process.env.ADMIN_API_TOKEN = "test-admin-token-xyz";
process.env.RAPIDAPI_KEY = "test-rapidapi-key-def";

// ─── Mock Supabase Client ─────────────────────────────────────────────────────

export interface MockSupabaseQueryBuilder {
  select: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  upsert: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  neq: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  is: ReturnType<typeof vi.fn>;
  gt: ReturnType<typeof vi.fn>;
  gte: ReturnType<typeof vi.fn>;
  lt: ReturnType<typeof vi.fn>;
  lte: ReturnType<typeof vi.fn>;
  like: ReturnType<typeof vi.fn>;
  ilike: ReturnType<typeof vi.fn>;
  order: ReturnType<typeof vi.fn>;
  limit: ReturnType<typeof vi.fn>;
  single: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
  range: ReturnType<typeof vi.fn>;
  match: ReturnType<typeof vi.fn>;
  or: ReturnType<typeof vi.fn>;
  filter: ReturnType<typeof vi.fn>;
  not: ReturnType<typeof vi.fn>;
}

export interface MockSupabaseClient {
  from: ReturnType<typeof vi.fn>;
  rpc: ReturnType<typeof vi.fn>;
  auth: {
    getUser: ReturnType<typeof vi.fn>;
    admin: {
      listUsers: ReturnType<typeof vi.fn>;
    };
  };
  storage: {
    from: ReturnType<typeof vi.fn>;
  };
}

/**
 * Creates a fully mocked Supabase client with chainable query builder.
 * All methods return `this` by default to support chaining.
 * Override specific returns with `.mockResolvedValueOnce()`.
 */
export function createMockSupabaseClient(): MockSupabaseClient {
  const queryBuilder: MockSupabaseQueryBuilder = {} as MockSupabaseQueryBuilder;

  // All chainable methods return the builder itself
  const chainableMethods: (keyof MockSupabaseQueryBuilder)[] = [
    "select",
    "insert",
    "update",
    "upsert",
    "delete",
    "eq",
    "neq",
    "in",
    "is",
    "gt",
    "gte",
    "lt",
    "lte",
    "like",
    "ilike",
    "order",
    "limit",
    "range",
    "match",
    "or",
    "filter",
    "not",
  ];

  for (const method of chainableMethods) {
    queryBuilder[method] = vi.fn().mockReturnValue(queryBuilder);
  }

  // Terminal methods return data
  queryBuilder.single = vi.fn().mockResolvedValue({ data: null, error: null });
  queryBuilder.maybeSingle = vi
    .fn()
    .mockResolvedValue({ data: null, error: null });

  // Make select also resolve as a terminal when awaited
  queryBuilder.select.mockImplementation(() => {
    const promise = Promise.resolve({ data: [], error: null, count: 0 });
    return Object.assign(promise, queryBuilder);
  });

  const client: MockSupabaseClient = {
    from: vi.fn().mockReturnValue(queryBuilder),
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: null },
        error: { message: "invalid token" },
      }),
      admin: {
        listUsers: vi
          .fn()
          .mockResolvedValue({ data: { users: [] }, error: null }),
      },
    },
    storage: {
      from: vi.fn().mockReturnValue({
        upload: vi
          .fn()
          .mockResolvedValue({ data: { path: "test" }, error: null }),
        getPublicUrl: vi.fn().mockReturnValue({
          data: { publicUrl: "https://test.supabase.co/storage/test" },
        }),
        download: vi.fn().mockResolvedValue({ data: new Blob(), error: null }),
      }),
    },
  };

  return client;
}

// ─── Mock pg-boss ─────────────────────────────────────────────────────────────

export interface MockPgBoss {
  send: ReturnType<typeof vi.fn>;
  sendAfter: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  work: ReturnType<typeof vi.fn>;
  schedule: ReturnType<typeof vi.fn>;
  unschedule: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
  complete: ReturnType<typeof vi.fn>;
  fail: ReturnType<typeof vi.fn>;
  fetch: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  getQueueSize: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  isConnected: boolean;
}

/**
 * Creates a mocked pg-boss instance with all queue operations.
 */
export function createMockPgBoss(): MockPgBoss {
  return {
    send: vi.fn().mockResolvedValue("job-id-123"),
    sendAfter: vi.fn().mockResolvedValue("job-id-delayed"),
    subscribe: vi.fn().mockResolvedValue(undefined),
    work: vi.fn().mockResolvedValue(undefined),
    schedule: vi.fn().mockResolvedValue(undefined),
    unschedule: vi.fn().mockResolvedValue(undefined),
    unsubscribe: vi.fn().mockResolvedValue(undefined),
    complete: vi.fn().mockResolvedValue(undefined),
    fail: vi.fn().mockResolvedValue(undefined),
    fetch: vi.fn().mockResolvedValue(null),
    cancel: vi.fn().mockResolvedValue(undefined),
    getQueueSize: vi.fn().mockResolvedValue(0),
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    isConnected: true,
  };
}

// ─── Mock Gemini Service ──────────────────────────────────────────────────────

export interface MockGeminiService {
  generateContent: ReturnType<typeof vi.fn>;
  generateContentStream: ReturnType<typeof vi.fn>;
  generateWithTools: ReturnType<typeof vi.fn>;
  summarizeTranscript: ReturnType<typeof vi.fn>;
}

/**
 * Creates a mocked Gemini service matching the GeminiService interface.
 */
export function createMockGeminiService(): MockGeminiService {
  return {
    generateContent: vi.fn().mockResolvedValue({
      text: "Test AI response",
      usage: { promptTokens: 100, completionTokens: 50 },
    }),
    generateContentStream: vi.fn().mockImplementation(async function* () {
      yield { text: "Test ", done: false };
      yield { text: "stream", done: true };
    }),
    generateWithTools: vi.fn().mockResolvedValue({
      text: "Tool result",
      toolCalls: [],
      usage: { promptTokens: 100, completionTokens: 50 },
    }),
    summarizeTranscript: vi
      .fn()
      .mockResolvedValue("Summarized transcript content"),
  };
}

// ─── Mock NestJS Request ──────────────────────────────────────────────────────

export interface MockRequest {
  headers: Record<string, string>;
  user?: {
    id: string;
    email: string;
    role: string;
  };
  query: Record<string, string>;
  body: Record<string, unknown>;
  params: Record<string, string>;
}

export function createMockRequest(
  overrides: Partial<MockRequest> = {},
): MockRequest {
  return {
    headers: {},
    query: {},
    body: {},
    params: {},
    ...overrides,
  };
}

export function createAuthenticatedRequest(
  userId = "test-user-id",
  email = "test@example.com",
): MockRequest {
  return createMockRequest({
    headers: { authorization: "Bearer valid-jwt-token" },
    user: { id: userId, email, role: "authenticated" },
  });
}

// ─── Mock NestJS Response ─────────────────────────────────────────────────────

export interface MockResponse {
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
  send: ReturnType<typeof vi.fn>;
  header: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  statusCode: number;
  writableEnded: boolean;
}

export function createMockResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    writableEnded: false,
    status: vi.fn(),
    json: vi.fn(),
    send: vi.fn(),
    header: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
    on: vi.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  res.send.mockReturnValue(res);
  res.header.mockReturnValue(res);
  return res;
}

// ─── Mock ExecutionContext (NestJS Guard testing) ─────────────────────────────

export function createMockExecutionContext(
  request: MockRequest = createMockRequest(),
) {
  return {
    switchToHttp: vi.fn().mockReturnValue({
      getRequest: vi.fn().mockReturnValue(request),
      getResponse: vi.fn().mockReturnValue(createMockResponse()),
    }),
    getHandler: vi.fn(),
    getClass: vi.fn(),
    getArgs: vi.fn().mockReturnValue([request]),
    getArgByIndex: vi.fn(),
    getType: vi.fn().mockReturnValue("http"),
  };
}

// ─── Mock ConfigService ──────────────────────────────────────────────────────

export function createMockConfigService(
  overrides: Record<string, string> = {},
) {
  const config: Record<string, string> = {
    DATABASE_URL: process.env.DATABASE_URL!,
    SUPABASE_URL: process.env.SUPABASE_URL!,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY!,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY!,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY!,
    APIFY_API_TOKEN: process.env.APIFY_API_TOKEN!,
    RSSHUB_BASE_URL: process.env.RSSHUB_BASE_URL!,
    PORT: process.env.PORT!,
    ADMIN_API_TOKEN: process.env.ADMIN_API_TOKEN!,
    RAPIDAPI_KEY: process.env.RAPIDAPI_KEY!,
    ...overrides,
  };

  return {
    get: vi.fn((key: string) => config[key]),
    getOrThrow: vi.fn((key: string) => {
      if (!(key in config)) throw new Error(`Missing config: ${key}`);
      return config[key];
    }),
  };
}

// ─── Mock SupabaseService ────────────────────────────────────────────────────

export function createMockSupabaseService() {
  const serviceClient = createMockSupabaseClient();
  const userClient = createMockSupabaseClient();

  return {
    getServiceRoleClient: vi.fn().mockReturnValue(serviceClient),
    getClientForUser: vi.fn().mockReturnValue(userClient),
    _serviceClient: serviceClient,
    _userClient: userClient,
  };
}

// ─── Mock Logger ──────────────────────────────────────────────────────────────

export function createMockLogger() {
  return {
    log: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    verbose: vi.fn(),
  };
}

// ─── Cleanup ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});
