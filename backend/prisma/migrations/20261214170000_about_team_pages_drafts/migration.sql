-- /about and /team said things about the newsroom that aren't so (owner,
-- 14 Dec 2026):
-- - /about: "Every story lists where its facts came from" (most name their
--   sources in the text; few fill in the source list) and "When AI tools
--   helped prepare a story, the story says so" (some stories are drafted
--   with AI tools; none was labelled yet).
-- - /team: Saloni Sharma was listed as "the Writer" but edits and
--   fact-checks without a byline; the News Desk was described as "short
--   updates published from official releases", but it signs most stories.
--
-- This only puts the corrections in as DRAFTS: nothing changes on the site
-- until someone publishes each page in the portal (Pages). Only where the
-- page has no unpublished draft and still says exactly what it said on
-- 14 Dec 2026; otherwise that page is left as it is. Data only.

-- /about, "How we work": the sources and AI principles.
UPDATE "site_content" AS sc SET
  "draft" = jsonb_set(jsonb_set(r."content", '{principles,items,0,body,value}', '[{"type":"text","text":"Our stories say where their facts came from, by name: the exchange filing, the regulator''s release or the official data behind them."}]'::jsonb), '{principles,items,1,body,value}', '[{"type":"text","text":"Some stories are drafted with the help of AI tools. They carry a label saying so, and an editor checks and approves every story before it goes out."}]'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."key" = 'about'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{principles,items,0,id}' = 'we-name-our-sources'
  AND r."content" #> '{principles,items,0,body,value}' = '[{"type":"text","text":"Every story lists where its facts came from, by name."}]'::jsonb
  AND r."content" #>> '{principles,items,1,id}' = 'we-say-when-ai-helped'
  AND r."content" #> '{principles,items,1,body,value}' = '[{"type":"text","text":"When AI tools helped prepare a story, the story says so, and an editor approved it before it went out."}]'::jsonb;

-- /team: Saloni Sharma's role, the Writers paragraph and the News Desk.
UPDATE "site_content" AS sc SET
  "draft" = jsonb_insert(jsonb_insert(jsonb_set(jsonb_set(r."content", '{body,content,6}', '{"type":"paragraph","content":[{"type":"text","text":"Stories with the byline \"StockVirtue News Desk\" are prepared by the newsroom as a team rather than by one writer: daily market updates, company and economy news, and explainers based on exchange filings, regulators'' releases and official data. Some are drafted with the help of AI tools and are labelled. The editor is responsible for them in the same way as for every other story."}]}'::jsonb), '{body,content,3}', '{"type":"paragraph","content":[{"type":"text","text":"A story written by one person carries that writer''s name; Aditya Kumar writes stories as well as editing them."}]}'::jsonb), '{body,content,2}', '{"type":"heading","attrs":{"level":2,"anchor":"editing-and-fact-checking"},"content":[{"type":"text","text":"Editing and fact-checking"}]}'::jsonb), '{body,content,3}', '{"type":"paragraph","content":[{"type":"text","text":"Saloni Sharma edits and fact-checks stories before they are published. This work doesn''t carry a byline."}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'CUSTOM'
  AND sc."slug" = 'team'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,0,attrs,anchor}' = 'editor'
  AND r."content" #>> '{body,content,2,attrs,anchor}' = 'writers'
  AND r."content" #> '{body,content,3}' = '{"type":"paragraph","content":[{"type":"text","text":"Saloni Sharma is the Writer at StockVirtue."}]}'::jsonb
  AND r."content" #>> '{body,content,5,attrs,anchor}' = 'news-desk'
  AND r."content" #> '{body,content,6}' = '{"type":"paragraph","content":[{"type":"text","text":"Stories with the byline \"StockVirtue News Desk\" are short updates published from official releases and other sources whose terms let us publish their text. The editor is responsible for them in the same way as for every other story."}]}'::jsonb;
