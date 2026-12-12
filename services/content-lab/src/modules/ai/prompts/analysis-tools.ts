/**
 * Gemini tool schemas for post analysis.
 * Ported IDENTICALLY from supabase/functions/_shared/analysisPrompts.ts.
 * Do NOT alter prompt text or schema shape.
 */

const CONTENT_TYPE_ENUM = [
  "news",
  "alert",
  "tool",
  "tutorial",
  "authority",
  "case_study",
  "comparison",
  "listicle",
  "story",
  "engagement_bait",
  "promotion",
] as const;

const SENTIMENT_ENUM = [
  "very_positive",
  "positive",
  "neutral",
  "negative",
  "very_negative",
] as const;

export const BASIC_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "extract_analysis",
      description: "Extract basic analysis from a social media post",
      parameters: {
        type: "object",
        properties: {
          overall_sentiment: {
            type: "string",
            enum: [...SENTIMENT_ENUM],
          },
          sentiment_score: {
            type: "number",
            description: "Sentiment score from -1 to 1",
          },
          topics: {
            type: "array",
            items: { type: "string" },
            description: "Main topics covered",
          },
          key_insights: {
            type: "array",
            items: { type: "string" },
            description: "Key takeaways",
          },
          content_type_classification: {
            type: "string",
            enum: [...CONTENT_TYPE_ENUM],
          },
        },
        required: [
          "overall_sentiment",
          "sentiment_score",
          "topics",
          "key_insights",
          "content_type_classification",
        ],
        additionalProperties: false,
      },
    },
  },
];

export const FULL_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "extract_analysis",
      description: "Extract structured analysis from a social media post",
      parameters: {
        type: "object",
        properties: {
          overall_sentiment: {
            type: "string",
            enum: [...SENTIMENT_ENUM],
            description: "Overall emotional tone of the content",
          },
          sentiment_score: {
            type: "number",
            description:
              "Sentiment score from -1 (very negative) to 1 (very positive)",
          },
          hook_text: {
            type: "string",
            description: "The opening hook or first compelling line",
          },
          hook_style: {
            type: "string",
            enum: [
              "question",
              "statistic",
              "story",
              "controversial",
              "how_to",
              "list",
              "quote",
              "challenge",
              "trending",
              "personal",
            ],
            description: "The style/type of hook used",
          },
          content_structure: {
            type: "string",
            description: "How the content is structured",
          },
          target_audience: {
            type: "string",
            description: "Who this content is aimed at",
          },
          topics: {
            type: "array",
            items: { type: "string" },
            description: "Main topics covered",
          },
          key_insights: {
            type: "array",
            items: { type: "string" },
            description: "Key takeaways",
          },
          common_questions: {
            type: "array",
            items: { type: "string" },
            description: "Questions the audience might have",
          },
          tool_mentions: {
            type: "array",
            items: { type: "string" },
            description: "Tools, apps, or products mentioned",
          },
          cta_type: {
            type: "string",
            description: "Type of call-to-action used",
          },
          content_format_notes: {
            type: "string",
            description: "Notes about the content format",
          },
          content_type_classification: {
            type: "string",
            enum: [...CONTENT_TYPE_ENUM],
            description: "The purpose/intent classification of this content",
          },
          primary_content_format: {
            type: "string",
            enum: [
              "short_video",
              "long_video",
              "carousel",
              "single_image",
              "text_post",
              "story",
              "live",
            ],
            description: "The primary format of the content piece",
          },
          target_audience_persona: {
            type: "string",
            description:
              "One-sentence description of who this content targets (e.g. 'Fitness enthusiasts aged 25-35 looking for quick home workout ideas')",
          },
          content_pillar: {
            type: "string",
            enum: [
              "educational",
              "entertainment",
              "inspirational",
              "promotional",
              "community",
              "behind_scenes",
            ],
            description: "The content pillar this post falls under",
          },
          notable_quotes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: {
                  type: "string",
                  description: "The exact quote text",
                },
                author: {
                  type: "string",
                  description:
                    "Who said it (creator name, commenter handle, or 'creator')",
                },
              },
              required: ["text", "author"],
            },
            description:
              "Notable quotes from the content with author attribution. Must include who said each quote.",
          },
          pain_points: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: {
                  type: "string",
                  description: "The pain point or problem described",
                },
                urgency: {
                  type: "string",
                  enum: ["high", "medium", "low"],
                  description:
                    "high = blocking/critical, medium = important but manageable, low = nice to solve",
                },
              },
              required: ["text", "urgency"],
            },
            description:
              "Audience pain points extracted from the content, categorized by urgency",
          },
          audience_sentiment_confidence: {
            type: "number",
            description:
              "Confidence score for the audience sentiment assessment (0.0 = guessing, 1.0 = very confident based on clear evidence)",
          },
          actionable_takeaways: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: {
                  type: "string",
                  description:
                    "A specific, concrete action someone could take. Not generic advice.",
                },
                effort: {
                  type: "string",
                  enum: ["low", "medium", "high"],
                  description:
                    "Estimated effort to implement: low (<1hr), medium (1-4hr), high (4hr+)",
                },
              },
              required: ["text", "effort"],
            },
            description:
              "Specific, actionable takeaways with effort estimates. Each must be concrete enough to act on immediately.",
          },
          content_audience_fit_score: {
            type: "number",
            description:
              "How well the content matches its target audience's needs (0-100). 0 = complete mismatch, 50 = partially relevant, 100 = perfect fit",
          },
          replicate_this: {
            type: "array",
            items: { type: "string" },
            description:
              "What specifically made this content work. Each item should be a concrete, replicable element (e.g. 'Opens with a specific dollar amount to create curiosity', 'Uses before/after screenshots as proof').",
          },
          framework: {
            type: "object",
            description:
              "Reverse-engineered content framework showing HOW and WHY the content was structured",
            properties: {
              type: {
                type: "string",
                description:
                  "Framework type (e.g. problem_solution, before_after, listicle_with_cta, storytelling, contrarian_take, social_proof, tutorial_walkthrough)",
              },
              hook_style: {
                type: "string",
                description:
                  "The hook technique used (e.g. contrarian_statement, bold_claim, question, statistic)",
              },
              hook_text: {
                type: "string",
                description: "The exact hook/opening line",
              },
              structure: {
                type: "array",
                items: { type: "string" },
                description:
                  'Ordered sections of the content (e.g. ["hook", "problem_setup", "solution_reveal", "proof", "cta"])',
              },
              emotional_triggers: {
                type: "array",
                items: { type: "string" },
                description:
                  "Emotional triggers leveraged (e.g. fear_of_missing_out, desire_for_efficiency, curiosity)",
              },
              target_audience: {
                type: "string",
                description: "Specific audience this framework targets",
              },
              content_format: {
                type: "string",
                description:
                  "The content format (e.g. youtube_long_form, twitter_thread, instagram_carousel, tiktok_short)",
              },
              estimated_production_effort: {
                type: "string",
                enum: ["low", "medium", "high"],
                description: "How much effort to produce this content",
              },
              replicability_score: {
                type: "number",
                description:
                  "How easily this framework can be replicated (0.0-1.0)",
              },
            },
            required: [
              "type",
              "structure",
              "emotional_triggers",
              "replicability_score",
            ],
          },
        },
        required: [
          "overall_sentiment",
          "sentiment_score",
          "topics",
          "key_insights",
          "content_type_classification",
          "framework",
        ],
        additionalProperties: false,
      },
    },
  },
];

export const TOOL_CHOICE = {
  type: "function" as const,
  function: { name: "extract_analysis" },
};
