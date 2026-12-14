-- The editorial and fact-checking policies said things about the newsroom
-- that aren't so (owner, 14 Dec 2026), like /about and /team did before
-- 20261214170000:
-- - "Every story carries the name of the person who wrote it": most stories
--   carry the team byline "StockVirtue News Desk";
-- - the News Desk was "short updates" published straight from official
--   releases (none is published that way now: they are full stories);
-- - "Every story lists / names its sources": most name them in the text;
-- - "our software takes out any sentence with a figure that isn't in the
--   source material": true of the newsroom's own AI tool only, and some
--   stories are drafted with other AI tools.
--
-- This only puts the corrections in as DRAFTS: nothing changes on the site
-- until someone publishes each page in the portal (Pages). Only where the
-- page has no unpublished draft and still says exactly what it said on
-- 14 Dec 2026; otherwise that page is left as it is. Data only.

-- /editorial-policy
UPDATE "site_content" AS sc SET
  "draft" = jsonb_set(jsonb_set(jsonb_set(r."content", '{body,content,4}', '{"type":"paragraph","content":[{"type":"text","text":"A story written by one person carries that writer''s name, which links to their author page. See "},{"type":"text","text":"our team","marks":[{"type":"link","attrs":{"href":"/team"}}]},{"type":"text","text":" for who does what."}]}'::jsonb), '{body,content,5}', '{"type":"paragraph","content":[{"type":"text","text":"Stories the newsroom prepares as a team, including those based on official releases such as RBI and SEBI press releases, carry the byline \"StockVirtue News Desk\"."}]}'::jsonb), '{body,content,7}', '{"type":"paragraph","content":[{"type":"text","text":"We report from primary sources wherever we can: stock exchange filings, company results and announcements, regulators such as SEBI and the RBI, government releases and official data. Our stories name their sources."}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'CUSTOM'
  AND sc."slug" = 'editorial-policy'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,3,attrs,anchor}' = 'bylines'
  AND r."content" #>> '{body,content,6,attrs,anchor}' = 'sources'
  AND r."content" #>> '{body,content,10,attrs,anchor}' = 'ai'
  AND r."content" #> '{body,content,4}' = '{"type":"paragraph","content":[{"type":"text","text":"Every story carries the name of the person who wrote it, and the name links to their author page. See "},{"type":"text","text":"our team","marks":[{"type":"link","attrs":{"href":"/team"}}]},{"type":"text","text":" for who does what."}]}'::jsonb
  AND r."content" #> '{body,content,5}' = '{"type":"paragraph","content":[{"type":"text","text":"Short updates that we publish straight from a source whose terms let us publish its text, such as an official press release, carry the byline \"StockVirtue News Desk\" and name that source."}]}'::jsonb
  AND r."content" #> '{body,content,7}' = '{"type":"paragraph","content":[{"type":"text","text":"We report from primary sources wherever we can: stock exchange filings, company results and announcements, regulators such as SEBI and the RBI, government releases and official data. Every story lists its sources by name."}]}'::jsonb;

-- /fact-checking-policy
UPDATE "site_content" AS sc SET
  "draft" = jsonb_set(jsonb_set(jsonb_set(jsonb_set(r."content", '{body,content,3}', '{"type":"paragraph","content":[{"type":"text","text":"We rely first on primary sources: NSE and BSE filings and announcements, company results and investor presentations, SEBI, the RBI and other regulators, government releases and official statistics. Our stories name their sources."}]}'::jsonb), '{body,content,7}', '{"type":"paragraph","content":[{"type":"text","text":"When AI tools help prepare a story, an editor checks it against the sources before approving it, and the story is labelled for readers. In drafts from the newsroom''s own AI tool, software also takes out any sentence with a figure that isn''t in the source material, and any long passage copied from a source."}]}'::jsonb), '{body,content,8}', '{"type":"heading","attrs":{"level":2,"anchor":"news-desk-updates"},"content":[{"type":"text","text":"News Desk stories"}]}'::jsonb), '{body,content,9}', '{"type":"paragraph","content":[{"type":"text","text":"Stories with the byline \"StockVirtue News Desk\" are prepared by the newsroom as a team, including stories based on official releases such as RBI and SEBI press releases. They are checked in the same way as every other story, and if one turns out to be wrong, we correct or retract it like any other."}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'CUSTOM'
  AND sc."slug" = 'fact-checking-policy'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,2,attrs,anchor}' = 'primary-sources'
  AND r."content" #>> '{body,content,6,attrs,anchor}' = 'ai-tools'
  AND r."content" #>> '{body,content,10,attrs,anchor}' = 'after-we-publish'
  AND r."content" #> '{body,content,3}' = '{"type":"paragraph","content":[{"type":"text","text":"We rely first on primary sources: NSE and BSE filings and announcements, company results and investor presentations, SEBI, the RBI and other regulators, government releases and official statistics. Every story names its sources."}]}'::jsonb
  AND r."content" #> '{body,content,7}' = '{"type":"paragraph","content":[{"type":"text","text":"When AI tools help prepare a story, our software takes out any sentence with a figure that isn''t in the source material, and any long passage copied from a source. An editor then checks the story against the sources before approving it, and the story is labelled for readers."}]}'::jsonb
  AND r."content" #> '{body,content,8}' = '{"type":"heading","attrs":{"level":2,"anchor":"news-desk-updates"},"content":[{"type":"text","text":"News Desk updates"}]}'::jsonb
  AND r."content" #> '{body,content,9}' = '{"type":"paragraph","content":[{"type":"text","text":"Some short updates are published automatically from a source whose terms let us publish its text, such as an official press release. They carry the byline \"StockVirtue News Desk\" and name the source. If one turns out to be wrong, we correct or retract it like any other story."}]}'::jsonb;
