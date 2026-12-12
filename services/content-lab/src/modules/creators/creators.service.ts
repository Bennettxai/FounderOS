import { Injectable, Logger, ForbiddenException } from "@nestjs/common";
import { SupabaseService } from "../supabase/supabase.service";

// ── Types ────────────────────────────────────────────────────────────────────

export interface MatchInput {
  handle: string;
  name: string;
  platform: string;
  profile_url: string;
}

export interface MatchResult {
  input_index: number;
  creator_id: string;
  creator_handle: string;
  creator_name: string;
  creator_platform: string;
  match_type:
    | "exact"
    | "handle_variant"
    | "cross_platform"
    | "name"
    | "url_contains";
  confidence: number;
}

export interface FuzzyMatchRequest {
  workspace_id: string;
  items: MatchInput[];
}

export interface FuzzyMatchResponse {
  matches: MatchResult[];
}

interface ExistingCreator {
  id: string;
  handle: string;
  name: string;
  platform: string;
  profile_url: string;
}

// ── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class CreatorsService {
  private readonly logger = new Logger(CreatorsService.name);

  constructor(private readonly supabase: SupabaseService) {}

  async fuzzyMatch(
    body: FuzzyMatchRequest,
    userId: string,
  ): Promise<FuzzyMatchResponse> {
    const db = this.supabase.getServiceRoleClient();

    // 1. Verify workspace membership
    const { data: membership } = await db
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", body.workspace_id)
      .eq("user_id", userId)
      .maybeSingle();

    if (!membership) {
      throw new ForbiddenException("Not a member of this workspace");
    }

    // 2. Fetch all creators for this workspace
    const { data: creators, error: dbError } = await db
      .from("creators")
      .select("id, handle, name, platform, profile_url")
      .eq("workspace_id", body.workspace_id);

    if (dbError) {
      throw new Error(`DB query failed: ${dbError.message}`);
    }

    if (!creators || creators.length === 0) {
      return { matches: [] };
    }

    // 3. Build lookup structures for efficient matching
    const byHandlePlatform = new Map<string, ExistingCreator>();
    const byNormalizedHandle = new Map<string, ExistingCreator[]>();
    const byHandleOnly = new Map<string, ExistingCreator[]>();

    for (const c of creators as ExistingCreator[]) {
      const h = (c.handle || "").toLowerCase();
      const p = (c.platform || "").toLowerCase();

      byHandlePlatform.set(`${h}:${p}`, c);

      const norm = this.normalizeHandle(h);
      if (!byNormalizedHandle.has(norm)) byNormalizedHandle.set(norm, []);
      byNormalizedHandle.get(norm)!.push(c);

      if (!byHandleOnly.has(h)) byHandleOnly.set(h, []);
      byHandleOnly.get(h)!.push(c);
    }

    // 4. Run matching algorithm for each input item
    const matches: MatchResult[] = [];

    for (let i = 0; i < body.items.length; i++) {
      const input = body.items[i];
      const inputHandle = (input.handle || "").toLowerCase();
      const inputPlatform = (input.platform || "").toLowerCase();
      const inputName = (input.name || "").toLowerCase().trim();

      // Pass 1: Exact match (confidence 1.0)
      const exactKey = `${inputHandle}:${inputPlatform}`;
      const exact = byHandlePlatform.get(exactKey);
      if (exact) {
        matches.push(this.buildMatch(i, exact, "exact", 1.0));
        continue;
      }

      // Pass 2: Handle variant (confidence 0.8)
      const normInput = this.normalizeHandle(inputHandle);
      if (normInput) {
        const variants = byNormalizedHandle.get(normInput) || [];
        const samePlatformVariant = variants.find(
          (c) => (c.platform || "").toLowerCase() === inputPlatform,
        );
        if (samePlatformVariant) {
          matches.push(
            this.buildMatch(i, samePlatformVariant, "handle_variant", 0.8),
          );
          continue;
        }
      }

      // Pass 3: URL contains handle (confidence 0.7)
      if (inputHandle) {
        const urlMatch = (creators as ExistingCreator[]).find(
          (c) =>
            c.profile_url && c.profile_url.toLowerCase().includes(inputHandle),
        );
        if (urlMatch) {
          matches.push(this.buildMatch(i, urlMatch, "url_contains", 0.7));
          continue;
        }
      }

      // Pass 4: Cross-platform (confidence 0.6)
      if (inputHandle) {
        const crossPlatform = byHandleOnly.get(inputHandle);
        if (crossPlatform && crossPlatform.length > 0) {
          matches.push(
            this.buildMatch(i, crossPlatform[0], "cross_platform", 0.6),
          );
          continue;
        }
      }

      // Pass 5: Name match (confidence 0.5)
      if (inputName && inputName.length >= 3) {
        const nameMatch = (creators as ExistingCreator[]).find((c) => {
          const cName = (c.name || "").toLowerCase();
          return cName.includes(inputName) || inputName.includes(cName);
        });

        if (nameMatch) {
          matches.push(this.buildMatch(i, nameMatch, "name", 0.5));
        }
      }
    }

    this.logger.log(
      `Fuzzy match: ${matches.length} matches for ${body.items.length} inputs in workspace ${body.workspace_id}`,
    );

    return { matches };
  }

  /** Strip common separators for fuzzy handle comparison */
  private normalizeHandle(handle: string): string {
    return handle.replace(/[_.-]/g, "").toLowerCase();
  }

  private buildMatch(
    inputIndex: number,
    creator: ExistingCreator,
    matchType: MatchResult["match_type"],
    confidence: number,
  ): MatchResult {
    return {
      input_index: inputIndex,
      creator_id: creator.id,
      creator_handle: creator.handle,
      creator_name: creator.name,
      creator_platform: creator.platform,
      match_type: matchType,
      confidence,
    };
  }
}
