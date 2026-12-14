-- The remaining policy pages said things that aren't so (owner, 14 Dec
-- 2026), like /about, /team and the editorial and fact-checking policies
-- before them (20261214170000, 20261214180000):
-- - Corrections policy: "small fixes … are made without a separate note"
--   implied other fixes get one; correction notes were retired on
--   6 Nov 2026, and every fix shows as the story's "Updated" time;
-- - Ethics policy: stories link to the app (the "From StockVirtue" panel,
--   the editor's promo box); it now says those links sit apart;
-- - Ownership and funding: a one person company has one owner, Aditya
--   Kumar (also the News Editor and the developer); Aman Pratap is the
--   CEO; "(Self Invested)" in plain words;
-- - Terms: the seed's "general template … have it reviewed by a qualified
--   lawyer" note was still on the live page, and complaints about news
--   stories are decided within 15 days (Reader feedback), not 30;
-- - Risk Disclaimer: says news stories aren't advice either.
--
-- This only puts the corrections in as DRAFTS: nothing changes on the site
-- until someone publishes each page in the portal (Pages; the Terms and the
-- Risk Disclaimer as ordinary changes, with a one-line summary). Only where
-- the page has no unpublished draft and still says exactly what it said on
-- 14 Dec 2026; otherwise that page is left as it is. Data only.

-- /corrections-policy
UPDATE "site_content" AS sc SET
  "draft" = jsonb_set(r."content", '{body,content,5}', '{"type":"paragraph","content":[{"type":"text","text":"Small fixes that don''t change the facts, such as a spelling mistake or a broken link, are made in the same way."}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'CUSTOM'
  AND sc."slug" = 'corrections-policy'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,3,attrs,anchor}' = 'how-we-correct'
  AND r."content" #>> '{body,content,6,attrs,anchor}' = 'withdrawn-stories'
  AND r."content" #> '{body,content,5}' = '{"type":"paragraph","content":[{"type":"text","text":"Small fixes that don''t change the facts, such as a spelling mistake or a broken link, are made without a separate note."}]}'::jsonb;

-- /ethics-policy
UPDATE "site_content" AS sc SET
  "draft" = jsonb_set(r."content", '{body,content,10}', '{"type":"paragraph","content":[{"type":"text","text":"StockVirtue also makes a stock market simulator app that uses virtual money. Our stories never tell readers to trade, and we don''t write news to promote the app. Links to the app sit in a box of their own, set apart from the story text."}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'CUSTOM'
  AND sc."slug" = 'ethics-policy'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,9,attrs,anchor}' = 'our-app'
  AND r."content" #>> '{body,content,11,attrs,anchor}' = 'people-in-the-news'
  AND r."content" #> '{body,content,10}' = '{"type":"paragraph","content":[{"type":"text","text":"StockVirtue also makes a stock market simulator app that uses virtual money. Our stories never tell readers to trade, and we don''t write news to promote the app."}]}'::jsonb;

-- /ownership-and-funding
UPDATE "site_content" AS sc SET
  "draft" = jsonb_set(jsonb_set(r."content", '{body,content,2}', '{"type":"paragraph","content":[{"type":"text","text":"The company is owned by Aditya Kumar, its only shareholder, who is also our News Editor and builds the website and app. Aman Pratap runs the company as its CEO."}]}'::jsonb), '{body,content,5}', '{"type":"paragraph","content":[{"type":"text","text":"StockVirtue is free to read and free to use. It is paid for by advertising on the website and in the app, and by the company''s own money. It has no outside investors."}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'CUSTOM'
  AND sc."slug" = 'ownership-and-funding'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,0,attrs,anchor}' = 'who-publishes'
  AND r."content" #>> '{body,content,4,attrs,anchor}' = 'funding'
  AND r."content" #>> '{body,content,6,attrs,anchor}' = 'advertising-and-journalism'
  AND r."content" #> '{body,content,2}' = '{"type":"paragraph","content":[{"type":"text","text":"The company is owned and run by Aman Pratap (CEO) and Aditya Kumar (Developer)."}]}'::jsonb
  AND r."content" #> '{body,content,5}' = '{"type":"paragraph","content":[{"type":"text","text":"StockVirtue is free to read and free to use. It is paid for by advertising on the website and in the app, and by the company''s own money (Self Invested)."}]}'::jsonb;

-- terms (legal)
UPDATE "site_content" AS sc SET
  "draft" = (jsonb_set(r."content", '{body,content,30}', '{"type":"paragraph","content":[{"text":"Complaints about personal data, or about content and conduct on the Service, go to our Grievance Officer","type":"text"},{"type":"token","attrs":{"name":"officer.name","before":", "}},{"text":": ","type":"text"},{"type":"token","attrs":{"as":"mailto","name":"officer.email"}},{"type":"token","attrs":{"name":"officer.phone","before":", "}},{"text":". We reply within ","type":"text"},{"type":"token","attrs":{"name":"privacy.responseDays"}},{"type":"text","text":" days. Complaints about our news stories are acknowledged within 24 hours and decided within 15 days, as our "},{"type":"text","text":"Reader feedback","marks":[{"type":"link","attrs":{"href":"/reader-feedback"}}]},{"type":"text","text":" page explains."}]}'::jsonb) #- '{body,content,31}'),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'LEGAL'
  AND sc."key" = 'terms'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,28,attrs,anchor}' = '14-contact-and-grievances'
  AND jsonb_array_length(r."content" #> '{body,content}') = 32
  AND r."content" #> '{body,content,30}' = '{"type":"paragraph","content":[{"text":"Complaints about personal data, or about content and conduct on the Service, go to our Grievance Officer","type":"text"},{"type":"token","attrs":{"name":"officer.name","before":", "}},{"text":": ","type":"text"},{"type":"token","attrs":{"as":"mailto","name":"officer.email"}},{"type":"token","attrs":{"name":"officer.phone","before":", "}},{"text":". We reply within ","type":"text"},{"type":"token","attrs":{"name":"privacy.responseDays"}},{"text":" days.","type":"text"}]}'::jsonb
  AND r."content" #> '{body,content,31}' = '{"type":"paragraph","attrs":{"variant":"note"},"content":[{"type":"text","text":"This document is a general template provided for convenience and does not constitute legal advice. Please have it reviewed by a qualified lawyer before relying on it."}]}'::jsonb;

-- disclaimer (legal)
UPDATE "site_content" AS sc SET
  "draft" = jsonb_set(r."content", '{body,content,3}', '{"type":"paragraph","content":[{"text":"Nothing in ","type":"text"},{"type":"token","attrs":{"name":"site.name"}},{"text":" — including news stories, prices, charts, tools, lessons, quizzes, leaderboards, or any output — is investment, financial, legal, or tax advice, or a recommendation to buy, sell, or hold any security. Content is for general information, education and illustration only.","type":"text"}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."kind" = 'LEGAL'
  AND sc."key" = 'disclaimer'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."status" = 'LIVE'
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,2,attrs,anchor}' = 'not-investment-advice'
  AND r."content" #> '{body,content,3}' = '{"type":"paragraph","content":[{"text":"Nothing in ","type":"text"},{"type":"token","attrs":{"name":"site.name"}},{"text":" — including prices, charts, tools, lessons, quizzes, leaderboards, or any output — is investment, financial, legal, or tax advice, or a recommendation to buy, sell, or hold any security. Content is for general education and illustration only.","type":"text"}]}'::jsonb;
