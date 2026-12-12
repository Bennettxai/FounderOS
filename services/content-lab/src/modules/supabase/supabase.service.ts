import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  createClient,
  SupabaseClient,
  SupabaseClientOptions,
} from "@supabase/supabase-js";
import type { AppEnv } from "../../config/env.validation";

@Injectable()
export class SupabaseService {
  private readonly serviceRoleClient: SupabaseClient;

  constructor(private readonly config: ConfigService<AppEnv, true>) {
    const url = this.config.get("SUPABASE_URL", { infer: true });
    const serviceRoleKey = this.config.get("SUPABASE_SERVICE_ROLE_KEY", {
      infer: true,
    });

    const opts: SupabaseClientOptions<"public"> = {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    };

    this.serviceRoleClient = createClient(url, serviceRoleKey, opts);
  }

  /**
   * Returns the service-role client that bypasses Row Level Security.
   * Use only in server-side contexts — never expose to clients.
   */
  getServiceRoleClient(): SupabaseClient {
    return this.serviceRoleClient;
  }

  /**
   * Returns a client scoped to a specific user's JWT.
   * Respects RLS policies — safe for user-context operations.
   *
   * @param userJwt - The user's access token from their session
   */
  getClientForUser(userJwt: string): SupabaseClient {
    const url = this.config.get("SUPABASE_URL", { infer: true });
    const anonKey = this.config.get("SUPABASE_ANON_KEY", { infer: true });

    return createClient(url, anonKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      global: {
        headers: {
          Authorization: `Bearer ${userJwt}`,
        },
      },
    });
  }
}
