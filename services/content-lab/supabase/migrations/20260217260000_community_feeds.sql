-- Community Feed Bundles: curated feed collections visible to all users
create table if not exists community_feed_bundles (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  description text,
  icon_emoji text default '📰',
  category text not null default 'general',
  tags text[] default '{}',
  feed_count int not null default 0,
  subscriber_count int not null default 0,
  is_featured boolean not null default false,
  is_active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Community Feed Items: individual RSS feeds OR signal creator profiles within a bundle
create table if not exists community_feed_items (
  id uuid primary key default gen_random_uuid(),
  bundle_id uuid not null references community_feed_bundles(id) on delete cascade,
  name text not null,
  -- For RSS items: the RSS feed URL. For signals: a descriptive URL or empty string.
  feed_url text not null default '',
  website_url text,
  -- 'rss' = RSS feed source, 'signal' = creator to scrape
  item_type text not null default 'rss' check (item_type in ('rss', 'signal')),
  -- For signal items: the creator profile URL to pass to create-signal
  profile_url text,
  -- For signal items: the platform (youtube, tiktok, instagram, twitter, etc.)
  platform text,
  icon_emoji text,
  category text,
  created_at timestamptz not null default now(),
  unique(bundle_id, feed_url)
);

-- Community Feed Subscriptions: tracks which workspaces subscribed
create table if not exists community_feed_subscriptions (
  id uuid primary key default gen_random_uuid(),
  bundle_id uuid not null references community_feed_bundles(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  subscribed_by uuid references auth.users(id),
  subscribed_at timestamptz not null default now(),
  unique(bundle_id, workspace_id)
);

-- Add UNIQUE constraint on rss_sources for safe upserts
create unique index if not exists rss_sources_feed_url_workspace_id_idx
  on rss_sources(feed_url, workspace_id);

-- Indexes
create index if not exists community_feed_items_bundle_id_idx on community_feed_items(bundle_id);
create index if not exists community_feed_items_item_type_idx on community_feed_items(item_type);
create index if not exists community_feed_subscriptions_workspace_id_idx on community_feed_subscriptions(workspace_id);
create index if not exists community_feed_subscriptions_bundle_id_idx on community_feed_subscriptions(bundle_id);

-- Auto-update feed_count trigger
create or replace function update_community_bundle_feed_count()
returns trigger as $$
begin
  if TG_OP = 'INSERT' then
    update community_feed_bundles set feed_count = feed_count + 1, updated_at = now() where id = NEW.bundle_id;
  elsif TG_OP = 'DELETE' then
    update community_feed_bundles set feed_count = feed_count - 1, updated_at = now() where id = OLD.bundle_id;
  end if;
  return null;
end;
$$ language plpgsql security definer;

create trigger trg_community_feed_items_count
  after insert or delete on community_feed_items
  for each row execute function update_community_bundle_feed_count();

-- Auto-update subscriber_count trigger
create or replace function update_community_bundle_subscriber_count()
returns trigger as $$
begin
  if TG_OP = 'INSERT' then
    update community_feed_bundles set subscriber_count = subscriber_count + 1, updated_at = now() where id = NEW.bundle_id;
  elsif TG_OP = 'DELETE' then
    update community_feed_bundles set subscriber_count = subscriber_count - 1, updated_at = now() where id = OLD.bundle_id;
  end if;
  return null;
end;
$$ language plpgsql security definer;

create trigger trg_community_feed_subscriptions_count
  after insert or delete on community_feed_subscriptions
  for each row execute function update_community_bundle_subscriber_count();

-- Counter reconciliation function — call periodically to fix drift
create or replace function reconcile_community_bundle_counts()
returns void as $$
begin
  update community_feed_bundles b
  set
    feed_count = coalesce(ic.cnt, 0),
    subscriber_count = coalesce(sc.cnt, 0),
    updated_at = now()
  from community_feed_bundles b2
  left join (
    select bundle_id, count(*) as cnt from community_feed_items group by bundle_id
  ) ic on ic.bundle_id = b2.id
  left join (
    select bundle_id, count(*) as cnt from community_feed_subscriptions group by bundle_id
  ) sc on sc.bundle_id = b2.id
  where b.id = b2.id
    and (b.feed_count != coalesce(ic.cnt, 0) or b.subscriber_count != coalesce(sc.cnt, 0));
end;
$$ language plpgsql security definer;

-- Floor constraint: prevent negative counters
alter table community_feed_bundles add constraint feed_count_non_negative check (feed_count >= 0);
alter table community_feed_bundles add constraint subscriber_count_non_negative check (subscriber_count >= 0);

-- RLS Policies
alter table community_feed_bundles enable row level security;
alter table community_feed_items enable row level security;
alter table community_feed_subscriptions enable row level security;

-- Bundles: all authenticated can SELECT active; platform admins can manage
create policy "Anyone can view active bundles"
  on community_feed_bundles for select
  to authenticated
  using (is_active = true);

create policy "Platform admins can manage bundles"
  on community_feed_bundles for all
  to authenticated
  using (
    exists (
      select 1 from user_profiles
      where user_profiles.id = auth.uid()
        and user_profiles.is_platform_admin = true
    )
  );

-- Items: all can SELECT; admins manage
create policy "Anyone can view bundle items"
  on community_feed_items for select
  to authenticated
  using (
    exists (
      select 1 from community_feed_bundles
      where community_feed_bundles.id = community_feed_items.bundle_id
        and community_feed_bundles.is_active = true
    )
  );

create policy "Platform admins can manage bundle items"
  on community_feed_items for all
  to authenticated
  using (
    exists (
      select 1 from user_profiles
      where user_profiles.id = auth.uid()
        and user_profiles.is_platform_admin = true
    )
  );

-- Subscriptions: workspace members manage own workspace
create policy "Workspace members can view own subscriptions"
  on community_feed_subscriptions for select
  to authenticated
  using (
    exists (
      select 1 from workspace_members
      where workspace_members.workspace_id = community_feed_subscriptions.workspace_id
        and workspace_members.user_id = auth.uid()
    )
  );

create policy "Workspace members can subscribe"
  on community_feed_subscriptions for insert
  to authenticated
  with check (
    exists (
      select 1 from workspace_members
      where workspace_members.workspace_id = community_feed_subscriptions.workspace_id
        and workspace_members.user_id = auth.uid()
    )
  );

create policy "Workspace members can unsubscribe"
  on community_feed_subscriptions for delete
  to authenticated
  using (
    exists (
      select 1 from workspace_members
      where workspace_members.workspace_id = community_feed_subscriptions.workspace_id
        and workspace_members.user_id = auth.uid()
    )
  );

-- ============================================================
-- SEED DATA: ICP-relevant bundles with real creators & feeds
-- ============================================================

-- Bundle definitions
insert into community_feed_bundles (name, slug, description, icon_emoji, category, tags, is_featured) values
  ('AI & Automation Creators', 'ai-automation-creators', 'Top creators building and teaching AI agents, automation, and AI-powered businesses. Track who''s leading the AI creator space.', '🤖', 'ai', array['ai', 'automation', 'agents', 'chatgpt', 'saas', 'no-code'], true),
  ('Business & Entrepreneurship', 'business-entrepreneurship', 'The biggest names in business content. Acquisition strategies, scaling, offers, and high-signal business advice.', '💼', 'business', array['business', 'entrepreneurship', 'scaling', 'acquisition', 'offers'], true),
  ('Content Creator Economy', 'content-creator-economy', 'Creators who teach other creators. YouTube growth, audience building, monetization strategies, and creator tools.', '🎬', 'creator-economy', array['youtube', 'creator', 'audience', 'monetization', 'growth'], true),
  ('Short Form & Viral Content', 'short-form-viral', 'The best short-form creators across TikTok, Reels, and Shorts. Study what goes viral and why.', '⚡', 'short-form', array['tiktok', 'reels', 'shorts', 'viral', 'hooks', 'editing'], true),
  ('Marketing & Growth', 'marketing-growth', 'Growth hackers, copywriters, and marketing strategists sharing what actually works. Newsletters, blogs, and social.', '📈', 'marketing', array['marketing', 'growth', 'copywriting', 'ads', 'seo', 'email'], true),
  ('SaaS & Indie Hackers', 'saas-indie-hackers', 'Founders building in public, sharing MRR updates, and teaching SaaS growth. Twitter/X heavy.', '🚀', 'saas', array['saas', 'indie-hacker', 'build-in-public', 'mrr', 'startup'], true),
  ('Personal Brand & Influence', 'personal-brand-influence', 'Creators who''ve mastered personal branding across platforms. Study their content systems and brand positioning.', '👤', 'personal-brand', array['personal-brand', 'influence', 'thought-leadership', 'linkedin', 'authority'], true),
  ('Tech News & AI Research', 'tech-news-ai', 'Stay current with AI breakthroughs, tech industry news, and research. RSS feeds from the best sources.', '📰', 'tech-news', array['tech', 'ai-news', 'research', 'startups', 'industry'], false),
  ('Finance & Investing Creators', 'finance-investing', 'Top finance YouTubers and investing content creators. Real estate, stocks, crypto, and financial literacy.', '💰', 'finance', array['finance', 'investing', 'real-estate', 'stocks', 'crypto'], false),
  ('Design & Creative', 'design-creative', 'UI/UX designers, brand designers, and creative directors sharing process and inspiration.', '🎨', 'design', array['design', 'ui-ux', 'branding', 'figma', 'creative'], false)
on conflict (slug) do nothing;

-- ============================================================
-- AI & Automation Creators (signals — YouTube, Twitter)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Liam Ottley', 'signal://youtube/LiamOttley', 'signal', 'https://www.youtube.com/@LiamOttley', 'youtube', '🤖', 'ai-agency'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Matt Wolfe', 'signal://youtube/maboroshi247', 'signal', 'https://www.youtube.com/@maboroshi247', 'youtube', '🧠', 'ai-tools'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'AI Jason', 'signal://youtube/AIJason', 'signal', 'https://www.youtube.com/@AIJason', 'youtube', '🔧', 'ai-dev'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Corbin Brown', 'signal://youtube/CorbinBrown', 'signal', 'https://www.youtube.com/@CorbinBrown', 'youtube', '⚙️', 'automation'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'All About AI', 'signal://youtube/AllAboutAI', 'signal', 'https://www.youtube.com/@AllAboutAI', 'youtube', '🎯', 'ai-tutorials'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Matthew Berman', 'signal://youtube/MatthewBerman', 'signal', 'https://www.youtube.com/@matthew_berman', 'youtube', '💡', 'ai-news'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'David Ondrej', 'signal://youtube/DavidOndrej', 'signal', 'https://www.youtube.com/@davidondrej', 'youtube', '🔬', 'ai-news'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Riley Brown', 'signal://youtube/RileyBrown', 'signal', 'https://www.youtube.com/@rileybrown_ai', 'youtube', '🛠️', 'ai-dev'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Sam Witteveen', 'signal://youtube/SamWitteveen', 'signal', 'https://www.youtube.com/@samwitteveenai', 'youtube', '📊', 'ai-dev'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Prompt Engineering', 'signal://youtube/PromptEngineering', 'signal', 'https://www.youtube.com/@PromptEngineering', 'youtube', '✍️', 'prompts'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'WorldofAI', 'signal://youtube/WorldofAI', 'signal', 'https://www.youtube.com/@intheworldofai', 'youtube', '🌍', 'ai-news'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Fireship', 'signal://youtube/Fireship', 'signal', 'https://www.youtube.com/@Fireship', 'youtube', '🔥', 'dev'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Two Minute Papers', 'signal://youtube/TwoMinutePapers', 'signal', 'https://www.youtube.com/@TwoMinutePapers', 'youtube', '📄', 'ai-research'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Nick Saraev', 'signal://youtube/NickSaraev', 'signal', 'https://www.youtube.com/@nicksaraev', 'youtube', '🔄', 'automation'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Igor Pogany', 'signal://youtube/IgorPogany', 'signal', 'https://www.youtube.com/@igorpogany', 'youtube', '💻', 'ai-agency'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Leon Silvers', 'signal://twitter/leonsilvers', 'signal', 'https://x.com/leonsilvers_', 'twitter', '🐦', 'ai-twitter'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Rowan Cheung', 'signal://twitter/rowancheung', 'signal', 'https://x.com/rowaborig', 'twitter', '📬', 'ai-newsletter'),
  ((select id from community_feed_bundles where slug = 'ai-automation-creators'), 'Ethan Mollick', 'signal://substack/oneusefulthing', 'signal', 'https://www.oneusefulthing.org/', 'substack', '🎓', 'ai-research')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Business & Entrepreneurship (signals — YouTube, Twitter)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Alex Hormozi', 'signal://youtube/AlexHormozi', 'signal', 'https://www.youtube.com/@AlexHormozi', 'youtube', '💪', 'business'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Iman Gadzhi', 'signal://youtube/ImanGadzhi', 'signal', 'https://www.youtube.com/@ImanGadzhi', 'youtube', '🏆', 'agency'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Nate Herk', 'signal://youtube/NateHerk', 'signal', 'https://www.youtube.com/@NateHerk', 'youtube', '🎯', 'ecom'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Codie Sanchez', 'signal://youtube/CodieSanchez', 'signal', 'https://www.youtube.com/@CodieSanchez', 'youtube', '🏪', 'acquisition'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'My First Million', 'signal://youtube/MyFirstMillion', 'signal', 'https://www.youtube.com/@MyFirstMillionPod', 'youtube', '💸', 'ideas'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Greg Isenberg', 'signal://youtube/GregIsenberg', 'signal', 'https://www.youtube.com/@GregIsenberg', 'youtube', '💡', 'startup-ideas'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Noah Kagan', 'signal://youtube/NoahKagan', 'signal', 'https://www.youtube.com/@noahkagan', 'youtube', '🌮', 'startup'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Patrick Bet-David', 'signal://youtube/PatrickBetDavid', 'signal', 'https://www.youtube.com/@patrickbetdavid', 'youtube', '📖', 'leadership'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Chris Williamson', 'signal://youtube/ChrisWilliamson', 'signal', 'https://www.youtube.com/@ChrisWillx', 'youtube', '🎙️', 'podcast'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Dan Martell', 'signal://youtube/DanMartell', 'signal', 'https://www.youtube.com/@DanMartell', 'youtube', '⏰', 'saas'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Simon Squibb', 'signal://youtube/SimonSquibb', 'signal', 'https://www.youtube.com/@SimonSquibb', 'youtube', '🎁', 'startup'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Steven Bartlett', 'signal://youtube/StevenBartlett', 'signal', 'https://www.youtube.com/@StevenBartlett', 'youtube', '🎤', 'podcast'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Leila Hormozi', 'signal://youtube/LeilaHormozi', 'signal', 'https://www.youtube.com/@LeilaHormozi', 'youtube', '👑', 'operations'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Sam Parr', 'signal://twitter/SamParr', 'signal', 'https://x.com/thesamparr', 'twitter', '🐦', 'media'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Shaan Puri', 'signal://twitter/ShaanPuri', 'signal', 'https://x.com/shaanvp', 'twitter', '🧠', 'ideas'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Sahil Bloom', 'signal://twitter/SahilBloom', 'signal', 'https://x.com/SahilBloom', 'twitter', '🌀', 'growth'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Alex Lieberman', 'signal://twitter/AlexLieberman', 'signal', 'https://x.com/businessbarista', 'twitter', '☕', 'media'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Hormozi (Instagram)', 'signal://instagram/AlexHormoziIG', 'signal', 'https://www.instagram.com/hormozi/', 'instagram', '📸', 'business'),
  ((select id from community_feed_bundles where slug = 'business-entrepreneurship'), 'Iman Gadzhi (Instagram)', 'signal://instagram/ImanGadzhiIG', 'signal', 'https://www.instagram.com/imangadzhi/', 'instagram', '📱', 'agency')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Content Creator Economy (signals — YouTube + RSS)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Ali Abdaal', 'signal://youtube/AliAbdaal', 'signal', 'https://www.youtube.com/@aliabdaal', 'youtube', '🎓', 'productivity'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Colin and Samir', 'signal://youtube/ColinAndSamir', 'signal', 'https://www.youtube.com/@ColinandSamir', 'youtube', '🎬', 'creator-biz'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Paddy Galloway', 'signal://youtube/PaddyGalloway', 'signal', 'https://www.youtube.com/@PaddyGalloway', 'youtube', '📊', 'youtube-strategy'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Think Media', 'signal://youtube/ThinkMedia', 'signal', 'https://www.youtube.com/@ThinkMedia', 'youtube', '📹', 'gear'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Matt D''Avella', 'signal://youtube/MattDAvella', 'signal', 'https://www.youtube.com/@mattdavella', 'youtube', '🎥', 'filmmaking'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Film Booth', 'signal://youtube/FilmBooth', 'signal', 'https://www.youtube.com/@FilmBooth', 'youtube', '🎞️', 'youtube-growth'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Jenny Hoyos', 'signal://youtube/JennyHoyos', 'signal', 'https://www.youtube.com/@JennyHoyos', 'youtube', '⚡', 'shorts'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Vanessa Lau', 'signal://youtube/VanessaLau', 'signal', 'https://www.youtube.com/@VanessaLau', 'youtube', '✨', 'social-growth'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Thomas Frank', 'signal://youtube/ThomasFrank', 'signal', 'https://www.youtube.com/@ThomasFrank', 'youtube', '📚', 'productivity'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Dan Koe', 'signal://youtube/DanKoe', 'signal', 'https://www.youtube.com/@DanKoe', 'youtube', '🧩', 'personal-brand'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Jay Clouse', 'signal://youtube/JayClouse', 'signal', 'https://www.youtube.com/@jayclouse', 'youtube', '🔬', 'creator-science'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Roberto Blake', 'signal://youtube/RobertoBlake', 'signal', 'https://www.youtube.com/@robertoblake', 'youtube', '🎨', 'creator-biz'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Vid IQ', 'signal://youtube/vidIQ', 'signal', 'https://www.youtube.com/@vidIQ', 'youtube', '📈', 'youtube-seo'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Creator Science (RSS)', 'https://www.creatorscience.com/rss/', 'rss', null, null, '🧪', 'newsletter'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'Tubefilter (RSS)', 'https://www.tubefilter.com/feed/', 'rss', null, null, '📺', 'news'),
  ((select id from community_feed_bundles where slug = 'content-creator-economy'), 'The Publish Press (RSS)', 'https://www.publishpress.com/feed/', 'rss', null, null, '📮', 'newsletter')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Short Form & Viral Content (signals — TikTok, YouTube, Instagram)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Khaby Lame', 'signal://tiktok/KhabyLame', 'signal', 'https://www.tiktok.com/@khaby.lame', 'tiktok', '🤷', 'comedy'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'MrBeast', 'signal://tiktok/MrBeast', 'signal', 'https://www.tiktok.com/@mrbeast', 'tiktok', '🏆', 'entertainment'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Gary Vee (TikTok)', 'signal://tiktok/GaryVeeTT', 'signal', 'https://www.tiktok.com/@garyvee', 'tiktok', '🔥', 'motivation'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Alex Hormozi (TikTok)', 'signal://tiktok/HormoziTT', 'signal', 'https://www.tiktok.com/@hormozi', 'tiktok', '💪', 'business'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Jenny Hoyos (Shorts)', 'signal://youtube/JennyHoyosShorts', 'signal', 'https://www.youtube.com/@JennyHoyos', 'youtube', '⚡', 'shorts-strategy'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'MrBeast (YouTube)', 'signal://youtube/MrBeastYT', 'signal', 'https://www.youtube.com/@MrBeast', 'youtube', '🎮', 'entertainment'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Dude Perfect', 'signal://youtube/DudePerfect', 'signal', 'https://www.youtube.com/@DudePerfect', 'youtube', '🏀', 'entertainment'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Iman Gadzhi (TikTok)', 'signal://tiktok/ImanTT', 'signal', 'https://www.tiktok.com/@imangadzhi', 'tiktok', '🏆', 'agency'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'The Watcher (Reels)', 'signal://instagram/TheWatcherReels', 'signal', 'https://www.instagram.com/watcher/', 'instagram', '👁️', 'entertainment'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Daniel Dalen', 'signal://tiktok/DanielDalen', 'signal', 'https://www.tiktok.com/@daniel.dalen', 'tiktok', '📱', 'editing'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Zach King', 'signal://tiktok/ZachKing', 'signal', 'https://www.tiktok.com/@zachking', 'tiktok', '🪄', 'visual-effects'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Noah Beck', 'signal://tiktok/NoahBeck', 'signal', 'https://www.tiktok.com/@noahbeck', 'tiktok', '🏄', 'lifestyle'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Addison Rae', 'signal://tiktok/AddisonRae', 'signal', 'https://www.tiktok.com/@addisonre', 'tiktok', '💃', 'entertainment'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Bella Poarch', 'signal://tiktok/BellaPoarch', 'signal', 'https://www.tiktok.com/@bellapoarch', 'tiktok', '🎵', 'music'),
  ((select id from community_feed_bundles where slug = 'short-form-viral'), 'Spencer X', 'signal://tiktok/SpencerX', 'signal', 'https://www.tiktok.com/@spencerx', 'tiktok', '🎤', 'beatbox')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Marketing & Growth (signals + RSS)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Gary Vaynerchuk', 'signal://youtube/GaryVee', 'signal', 'https://www.youtube.com/@garyvee', 'youtube', '🔥', 'social-media'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Neil Patel', 'signal://youtube/NeilPatel', 'signal', 'https://www.youtube.com/@NeilPatel', 'youtube', '📊', 'seo'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Chris Do (The Futur)', 'signal://youtube/ChrisDo', 'signal', 'https://www.youtube.com/@thefutur', 'youtube', '🎨', 'creative-biz'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Vanessa Lau', 'signal://youtube/VanessaLauMktg', 'signal', 'https://www.youtube.com/@VanessaLau', 'youtube', '✨', 'social-growth'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Alex Cattoni', 'signal://youtube/AlexCattoni', 'signal', 'https://www.youtube.com/@AlexCattoni', 'youtube', '✍️', 'copywriting'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Wes McDowell', 'signal://youtube/WesMcDowell', 'signal', 'https://www.youtube.com/@waborig', 'youtube', '🌐', 'web-marketing'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Seth Godin', 'signal://substack/SethGodin', 'signal', 'https://seths.blog/', 'blog', '📝', 'marketing-philosophy'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Social Media Examiner (RSS)', 'https://www.socialmediaexaminer.com/feed/', 'rss', null, null, '📊', 'social-media'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Buffer Blog (RSS)', 'https://buffer.com/resources/feed/', 'rss', null, null, '💜', 'social-tools'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'HubSpot Marketing (RSS)', 'https://blog.hubspot.com/marketing/rss.xml', 'rss', null, null, '🟠', 'inbound'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Content Marketing Institute (RSS)', 'https://contentmarketinginstitute.com/feed/', 'rss', null, null, '📝', 'content'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Copyblogger (RSS)', 'https://copyblogger.com/feed/', 'rss', null, null, '✏️', 'copywriting'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Ahrefs Blog (RSS)', 'https://ahrefs.com/blog/feed/', 'rss', null, null, '🔗', 'seo'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Moz Blog (RSS)', 'https://moz.com/blog/feed', 'rss', null, null, '🔍', 'seo'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Gary Vee (LinkedIn)', 'signal://linkedin/GaryVeeLI', 'signal', 'https://www.linkedin.com/in/garyvaynerchuk/', 'linkedin', '💼', 'thought-leadership'),
  ((select id from community_feed_bundles where slug = 'marketing-growth'), 'Gary Vee (Instagram)', 'signal://instagram/GaryVeeIG', 'signal', 'https://www.instagram.com/garyvee/', 'instagram', '📸', 'short-form')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- SaaS & Indie Hackers (signals — Twitter/X, YouTube, Substack)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Pieter Levels', 'signal://twitter/levelsio', 'signal', 'https://x.com/levelsio', 'twitter', '🏗️', 'build-in-public'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Marc Lou', 'signal://twitter/marclouvion', 'signal', 'https://x.com/marc_louvion', 'twitter', '🚢', 'ship-fast'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Danny Postma', 'signal://twitter/dannypostma', 'signal', 'https://x.com/dannypostmaa', 'twitter', '🤖', 'ai-saas'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Tony Dinh', 'signal://twitter/tonydinh', 'signal', 'https://x.com/tdinh_me', 'twitter', '🛠️', 'indie-dev'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Arvid Kahl', 'signal://twitter/arvidkahl', 'signal', 'https://x.com/arvidkahl', 'twitter', '📘', 'bootstrap'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Jon Yongfook', 'signal://twitter/yongfook', 'signal', 'https://x.com/yongfook', 'twitter', '📈', 'saas-metrics'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Dan Martell (YouTube)', 'signal://youtube/DanMartellSaaS', 'signal', 'https://www.youtube.com/@DanMartell', 'youtube', '⏰', 'saas-growth'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Micro SaaS HQ', 'signal://twitter/MicroSaaSHQ', 'signal', 'https://x.com/microsaashq', 'twitter', '🔬', 'micro-saas'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Indie Hackers (RSS)', 'https://www.indiehackers.com/feed.xml', 'rss', null, null, '💻', 'community'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'SaaStr (RSS)', 'https://www.saastr.com/feed/', 'rss', null, null, '📈', 'saas'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Lenny''s Newsletter (RSS)', 'https://www.lennysnewsletter.com/feed', 'rss', null, null, '💡', 'product'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'First Round Review (RSS)', 'https://review.firstround.com/feed.xml', 'rss', null, null, '🎯', 'startup'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'a16z Blog (RSS)', 'https://a16z.com/feed/', 'rss', null, null, '🅰️', 'vc'),
  ((select id from community_feed_bundles where slug = 'saas-indie-hackers'), 'Hacker News (RSS)', 'https://hnrss.org/frontpage', 'rss', null, null, '🟧', 'tech')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Personal Brand & Influence (signals — multi-platform)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Dan Koe', 'signal://youtube/DanKoePB', 'signal', 'https://www.youtube.com/@DanKoe', 'youtube', '🧩', 'one-person-biz'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Chris Do (The Futur)', 'signal://youtube/ChrisDoPB', 'signal', 'https://www.youtube.com/@thefutur', 'youtube', '🎨', 'creative-biz'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Justin Welsh', 'signal://twitter/JustinWelsh', 'signal', 'https://x.com/thejustinwelsh', 'twitter', '✍️', 'linkedin-growth'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Dickie Bush', 'signal://twitter/DickieBush', 'signal', 'https://x.com/dickiebush', 'twitter', '🚢', 'writing'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Nicolas Cole', 'signal://twitter/NicolasCole', 'signal', 'https://x.com/Nicolascole77', 'twitter', '📝', 'writing'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Sahil Bloom', 'signal://twitter/SahilBloomPB', 'signal', 'https://x.com/SahilBloom', 'twitter', '🌀', 'newsletters'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Jay Clouse', 'signal://youtube/JayClousePB', 'signal', 'https://www.youtube.com/@jayclouse', 'youtube', '🔬', 'creator-science'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Vanessa Van Edwards', 'signal://youtube/VanessaVanEdwards', 'signal', 'https://www.youtube.com/@ScienceofPeople', 'youtube', '🤝', 'communication'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Alex Hormozi (LinkedIn)', 'signal://linkedin/HormoziLI', 'signal', 'https://www.linkedin.com/in/alexhormozi/', 'linkedin', '💼', 'thought-leadership'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Justin Welsh (LinkedIn)', 'signal://linkedin/JustinWelshLI', 'signal', 'https://www.linkedin.com/in/justinwelsh/', 'linkedin', '📊', 'solopreneur'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Steven Bartlett (Instagram)', 'signal://instagram/StevenBartlettIG', 'signal', 'https://www.instagram.com/stevenbartlett/', 'instagram', '🎤', 'podcast'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Dan Koe (Twitter)', 'signal://twitter/DanKoeTwitter', 'signal', 'https://x.com/thedankoe', 'twitter', '🧠', 'philosophy'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Tim Ferriss', 'signal://twitter/TimFerriss', 'signal', 'https://x.com/tferriss', 'twitter', '⏱️', 'lifestyle'),
  ((select id from community_feed_bundles where slug = 'personal-brand-influence'), 'Naval Ravikant', 'signal://twitter/Naval', 'signal', 'https://x.com/naval', 'twitter', '🧘', 'wisdom')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Tech News & AI Research (RSS feeds)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'TechCrunch', 'https://techcrunch.com/feed/', 'rss', null, null, '📰', 'tech'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'The Verge', 'https://www.theverge.com/rss/index.xml', 'rss', null, null, '🔷', 'tech'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index', 'rss', null, null, '🔬', 'tech'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'MIT Technology Review', 'https://www.technologyreview.com/feed/', 'rss', null, null, '🎓', 'ai-research'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Hacker News', 'https://hnrss.org/frontpage', 'rss', null, null, '🟧', 'tech'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'The Information', 'https://www.theinformation.com/feed', 'rss', null, null, '🗞️', 'tech-business'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Stratechery', 'https://stratechery.com/feed/', 'rss', null, null, '🧠', 'analysis'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Benedict Evans', 'https://www.ben-evans.com/benedictevans?format=rss', 'rss', null, null, '📊', 'analysis'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'OpenAI Blog', 'https://openai.com/blog/rss.xml', 'rss', null, null, '🤖', 'ai'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Anthropic Research', 'https://www.anthropic.com/feed', 'rss', null, null, '🔮', 'ai'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Google AI Blog', 'https://blog.google/technology/ai/rss/', 'rss', null, null, '🔵', 'ai'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Wired', 'https://www.wired.com/feed/', 'rss', null, null, '⚡', 'tech'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'The Batch (deeplearning.ai)', 'https://www.deeplearning.ai/the-batch/feed/', 'rss', null, null, '📬', 'ai-newsletter'),
  ((select id from community_feed_bundles where slug = 'tech-news-ai'), 'Import AI Newsletter', 'https://importai.substack.com/feed', 'rss', null, null, '📥', 'ai-newsletter')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Finance & Investing Creators (signals — YouTube)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Graham Stephan', 'signal://youtube/GrahamStephan', 'signal', 'https://www.youtube.com/@GrahamStephan', 'youtube', '🏠', 'real-estate'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Andrei Jikh', 'signal://youtube/AndreiJikh', 'signal', 'https://www.youtube.com/@AndreiJikh', 'youtube', '💳', 'investing'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Mark Tilbury', 'signal://youtube/MarkTilbury', 'signal', 'https://www.youtube.com/@MarkTilbury', 'youtube', '💰', 'wealth'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Minority Mindset', 'signal://youtube/MinorityMindset', 'signal', 'https://www.youtube.com/@MinorityMindset', 'youtube', '🧮', 'finance-education'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Nate O''Brien', 'signal://youtube/NateOBrien', 'signal', 'https://www.youtube.com/@NateOBrien', 'youtube', '📈', 'investing'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Meet Kevin', 'signal://youtube/MeetKevin', 'signal', 'https://www.youtube.com/@MeetKevin', 'youtube', '🏘️', 'real-estate'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Caleb Hammer', 'signal://youtube/CalebHammer', 'signal', 'https://www.youtube.com/@CalebHammer', 'youtube', '🔨', 'financial-literacy'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Coin Bureau', 'signal://youtube/CoinBureau', 'signal', 'https://www.youtube.com/@CoinBureau', 'youtube', '🪙', 'crypto'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Raoul Pal', 'signal://twitter/RaoulPal', 'signal', 'https://x.com/RaoulGMI', 'twitter', '🌐', 'macro'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Morning Brew (RSS)', 'https://www.morningbrew.com/feed', 'rss', null, null, '☕', 'newsletter'),
  ((select id from community_feed_bundles where slug = 'finance-investing'), 'Bloomberg Markets (RSS)', 'https://feeds.bloomberg.com/markets/news.rss', 'rss', null, null, '📊', 'markets')
on conflict (bundle_id, feed_url) do nothing;

-- ============================================================
-- Design & Creative (signals — YouTube, Twitter)
-- ============================================================
insert into community_feed_items (bundle_id, name, feed_url, item_type, profile_url, platform, icon_emoji, category) values
  ((select id from community_feed_bundles where slug = 'design-creative'), 'Juxtopposed', 'signal://youtube/Juxtopposed', 'signal', 'https://www.youtube.com/@juxtopposed', 'youtube', '🎨', 'web-design'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'DesignCourse', 'signal://youtube/DesignCourse', 'signal', 'https://www.youtube.com/@DesignCourse', 'youtube', '🖥️', 'ui-design'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'Flux Academy', 'signal://youtube/FluxAcademy', 'signal', 'https://www.youtube.com/@FluxAcademy', 'youtube', '🌊', 'web-design'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'The Futur', 'signal://youtube/TheFuturDesign', 'signal', 'https://www.youtube.com/@thefutur', 'youtube', '✨', 'design-business'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'Figma', 'signal://youtube/Figma', 'signal', 'https://www.youtube.com/@Figma', 'youtube', '🟣', 'tools'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'Charli Marie', 'signal://youtube/CharliMarie', 'signal', 'https://www.youtube.com/@charlimarie', 'youtube', '💖', 'design-life'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'Satori Graphics', 'signal://youtube/SatoriGraphics', 'signal', 'https://www.youtube.com/@SatoriGraphics', 'youtube', '📐', 'graphic-design'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'Dann Petty', 'signal://twitter/DannPetty', 'signal', 'https://x.com/DannPetty', 'twitter', '🔥', 'freelance-design'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'Smashing Magazine (RSS)', 'https://www.smashingmagazine.com/feed/', 'rss', null, null, '📕', 'web-dev'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'A List Apart (RSS)', 'https://alistapart.com/main/feed/', 'rss', null, null, '📋', 'web-standards'),
  ((select id from community_feed_bundles where slug = 'design-creative'), 'CSS-Tricks (RSS)', 'https://css-tricks.com/feed/', 'rss', null, null, '🎯', 'css')
on conflict (bundle_id, feed_url) do nothing;
