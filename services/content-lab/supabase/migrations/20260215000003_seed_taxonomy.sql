-- ============================================
-- SEED NICHE TAXONOMY - 3-Level Hierarchy
-- ============================================
-- Level 0: Regions (top-level)
-- Level 1: Industries (parent = Global region)
-- Level 2: Sub-Niches (parent = Industry)

BEGIN;

-- ============================
-- LEVEL 0: Regions
-- ============================
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji) VALUES
  ('Global',             'global',             'Worldwide coverage',                 'region', NULL, '🌍'),
  ('United States',      'united-states',      'US-based signals',                   'region', NULL, '🇺🇸'),
  ('United Kingdom',     'united-kingdom',     'UK-based signals',                   'region', NULL, '🇬🇧'),
  ('Canada',             'canada',             'Canada-based signals',               'region', NULL, '🇨🇦'),
  ('EU / Europe',        'eu-europe',          'European Union & broader Europe',    'region', NULL, '🇪🇺'),
  ('India',              'india',              'India-based signals',                'region', NULL, '🇮🇳'),
  ('Latin America',      'latin-america',      'LATAM region signals',               'region', NULL, '🌎'),
  ('Middle East',        'middle-east',        'Middle East region signals',         'region', NULL, '🏜️'),
  ('Southeast Asia',     'southeast-asia',     'SEA region signals',                 'region', NULL, '🌏'),
  ('Australia & NZ',     'australia-nz',       'Australia and New Zealand signals',  'region', NULL, '🦘');

-- ============================
-- LEVEL 1: Industries (parent = Global)
-- ============================
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT
  ind.name, ind.slug, ind.description, 'industry', g.id, ind.emoji
FROM (VALUES
  ('Technology',                'technology',                'Tech industry signals',            '💻'),
  ('Finance & Fintech',         'finance-fintech',           'Financial services & fintech',     '💰'),
  ('Media & Entertainment',     'media-entertainment',       'Media, entertainment & content',   '🎬'),
  ('Marketing & Advertising',   'marketing-advertising',     'Marketing, ads & growth',          '📢'),
  ('Health & Biotech',          'health-biotech',            'Healthcare & biotechnology',       '🧬'),
  ('Education & EdTech',        'education-edtech',          'Education & learning platforms',   '📚'),
  ('Real Estate & PropTech',    'real-estate-proptech',      'Real estate & property tech',      '🏠'),
  ('Energy & Climate',          'energy-climate',            'Energy, sustainability & climate', '⚡'),
  ('Government & Policy',       'government-policy',         'Government, regulation & policy',  '🏛️'),
  ('E-Commerce & Retail',       'ecommerce-retail',          'Online commerce & retail',         '🛒')
) AS ind(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'global') g;

-- ============================
-- LEVEL 2: Sub-Niches
-- ============================

-- Technology sub-niches
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, 'niche', p.id, sub.emoji
FROM (VALUES
  ('AI Agents',          'ai-agents',          'Autonomous AI agents & assistants',     '🤖'),
  ('AI Influencers',     'ai-influencers',     'AI thought leaders & commentators',     '🧠'),
  ('SaaS Builders',      'saas-builders',      'SaaS founders & builders',              '🔧'),
  ('Open Source',        'open-source',        'Open source projects & contributors',   '🌐'),
  ('Dev Tools & Infra',  'dev-tools-infra',    'Developer tools & infrastructure',      '⚙️'),
  ('Cybersecurity',      'cybersecurity',      'Security researchers & practitioners',  '🔒'),
  ('No-Code / Low-Code', 'no-code-low-code',   'No-code & low-code platforms',          '🧩'),
  ('Startups & VC',      'startups-vc',        'Startup founders & venture capital',    '🚀')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'technology') p;

-- Finance & Fintech sub-niches
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, 'niche', p.id, sub.emoji
FROM (VALUES
  ('Crypto & Web3',      'crypto-web3',        'Cryptocurrency, blockchain & Web3',     '🪙')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'finance-fintech') p;

-- Marketing & Advertising sub-niches
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, 'niche', p.id, sub.emoji
FROM (VALUES
  ('Content Creation',        'content-creation',        'Content creators & strategies',           '✍️'),
  ('Social Media Marketing',  'social-media-marketing',  'Social media growth & tactics',           '📱'),
  ('Creator Economy',         'creator-economy',         'Creator platforms, monetization & tools',  '💡')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'marketing-advertising') p;

-- Media & Entertainment sub-niches
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, 'niche', p.id, sub.emoji
FROM (VALUES
  ('Gaming & Esports',   'gaming-esports',     'Gaming industry & esports',             '🎮')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'media-entertainment') p;

-- Education & EdTech sub-niches
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, 'niche', p.id, sub.emoji
FROM (VALUES
  ('Science & Research',  'science-research',   'Scientific research & discoveries',     '🔬')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'education-edtech') p;

-- Government & Policy sub-niches
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, 'niche', p.id, sub.emoji
FROM (VALUES
  ('Politics & Policy',   'politics-policy',    'Political commentary & policy analysis', '🗳️')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'government-policy') p;

-- Health & Biotech sub-niches
INSERT INTO niches (name, slug, description, niche_type, parent_id, icon_emoji)
SELECT sub.name, sub.slug, sub.description, 'niche', p.id, sub.emoji
FROM (VALUES
  ('Lifestyle & Wellness', 'lifestyle-wellness', 'Health, fitness & lifestyle content',   '🧘')
) AS sub(name, slug, description, emoji)
CROSS JOIN (SELECT id FROM niches WHERE slug = 'health-biotech') p;

COMMIT;
