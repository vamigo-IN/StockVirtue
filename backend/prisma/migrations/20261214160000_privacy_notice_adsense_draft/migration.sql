-- Privacy notice: the advertising-cookie wording Google AdSense requires
-- of every site that shows its ads (owner, 14 Dec 2026): third-party vendors,
-- including Google, use cookies to serve ads based on prior visits; Google's
-- advertising cookies; opting out at Google's Ads Settings and at
-- www.aboutads.info. Added to 9. Cookies of /privacy and /privacy/hi.
--
-- This only puts the change in as a DRAFT of both notices: nothing reaches
-- the website until a Super Admin publishes it in the portal (Pages ›
-- Privacy notice) as a minor change. It describes the advertising cookies
-- the notice already lists; it adds no cookie and no purpose.
--
-- Only where a notice has no unpublished draft, its Cookies section is still
-- as seeded on 3 Nov 2026, and it doesn't have the wording yet; otherwise
-- that notice is left as it is. Data only: no schema change.

-- English (/privacy): after the "Advertising" paragraph of 9. Cookies.
UPDATE "site_content" AS sc SET
  "draft" = jsonb_insert(jsonb_insert(r."content", '{body,content,31}', '{"type":"paragraph","content":[{"type":"text","text":"Google and other ad vendors","marks":[{"type":"bold"}]},{"type":"text","text":": third-party vendors, including Google, use cookies to serve ads based on your prior visits to this website or other websites. Google''s use of advertising cookies enables it and its partners to serve ads to you based on your visits to this site and/or other sites on the Internet. Other ad vendors and ad networks that Google works with may also use cookies to serve ads here. On this site, ads are chosen this way only if you agree to advertising cookies."}]}'::jsonb), '{body,content,32}', '{"type":"paragraph","content":[{"type":"text","text":"You can opt out of personalised advertising in Google''s "},{"type":"text","text":"Ads Settings","marks":[{"type":"link","attrs":{"href":"https://www.google.com/settings/ads"}}]},{"type":"text","text":", and opt out of many other vendors'' use of cookies for personalised advertising at "},{"type":"text","text":"www.aboutads.info","marks":[{"type":"link","attrs":{"href":"https://www.aboutads.info"}}]},{"type":"text","text":". Google explains "},{"type":"text","text":"how it uses information from sites that use its services","marks":[{"type":"link","attrs":{"href":"https://policies.google.com/technologies/partner-sites"}}]},{"type":"text","text":"."}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."key" = 'privacy'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,27,attrs,anchor}' = 'cookies'
  AND r."content" #> '{body,content,30}' = '{"type":"paragraph","content":[{"text":"Advertising","type":"text","marks":[{"type":"bold"}]},{"text":", only if you agree: personalised Google AdSense ads (","type":"text"},{"text":"__gads","type":"text","marks":[{"type":"code"}]},{"text":", ","type":"text"},{"text":"__gpi","type":"text","marks":[{"type":"code"}]},{"text":") and the Meta Pixel (","type":"text"},{"text":"_fbp","type":"text","marks":[{"type":"code"}]},{"text":"). If you say no, ads, where shown, are chosen from the page you are reading, not from you.","type":"text"}]}'::jsonb
  AND r."content" #>> '{body,content,31,content,0,attrs,name}' = 'cookies.servicesInUse'
  AND strpos(r."content"::text, 'aboutads.info') = 0;

-- Hindi (/privacy/hi): after the paragraph of 9. कुकीज़.
UPDATE "site_content" AS sc SET
  "draft" = jsonb_insert(jsonb_insert(r."content", '{body,content,25}', '{"type":"paragraph","content":[{"type":"text","text":"Google और अन्य विज्ञापन विक्रेता","marks":[{"type":"bold"}]},{"type":"text","text":": Google सहित तृतीय-पक्ष विक्रेता इस वेबसाइट या अन्य वेबसाइटों पर आपकी पिछली विज़िट के आधार पर विज्ञापन दिखाने के लिए कुकीज़ का उपयोग करते हैं। Google द्वारा विज्ञापन कुकीज़ का उपयोग उसे और उसके भागीदारों को इस साइट और/या इंटरनेट की अन्य साइटों पर आपकी विज़िट के आधार पर आपको विज्ञापन दिखाने में सक्षम बनाता है। Google जिन अन्य विज्ञापन विक्रेताओं और विज्ञापन नेटवर्कों के साथ काम करता है, वे भी यहाँ विज्ञापन दिखाने के लिए कुकीज़ का उपयोग कर सकते हैं। इस साइट पर विज्ञापन इस तरह केवल तभी चुने जाते हैं जब आप विज्ञापन कुकीज़ के लिए सहमति देते हैं।"}]}'::jsonb), '{body,content,26}', '{"type":"paragraph","content":[{"type":"text","text":"आप Google की "},{"type":"text","text":"विज्ञापन सेटिंग (Ads Settings)","marks":[{"type":"link","attrs":{"href":"https://www.google.com/settings/ads"}}]},{"type":"text","text":" में व्यक्तिगत विज्ञापन बंद कर सकते हैं, और "},{"type":"text","text":"www.aboutads.info","marks":[{"type":"link","attrs":{"href":"https://www.aboutads.info"}}]},{"type":"text","text":" पर कई अन्य विक्रेताओं द्वारा व्यक्तिगत विज्ञापनों के लिए कुकीज़ का उपयोग बंद कर सकते हैं। Google बताता है कि "},{"type":"text","text":"वह अपनी सेवाओं का उपयोग करने वाली साइटों की जानकारी का उपयोग कैसे करता है","marks":[{"type":"link","attrs":{"href":"https://policies.google.com/technologies/partner-sites?hl=hi"}}]},{"type":"text","text":"।"}]}'::jsonb),
  "draftVersion" = sc."draftVersion" + 1,
  "draftUpdatedAt" = CURRENT_TIMESTAMP,
  "draftUpdatedById" = NULL,
  "updatedAt" = CURRENT_TIMESTAMP
FROM "site_content_revisions" AS r
WHERE sc."key" = 'privacy-hi'
  AND r."id" = sc."publishedRevisionId"
  AND r."schemaVersion" = sc."schemaVersion"
  AND sc."draft" IS NULL
  AND sc."draftRestoredFromId" IS NULL
  AND r."content" #>> '{body,content,23,attrs,anchor}' = 'cookies'
  AND r."content" #> '{body,content,24}' = '{"type":"paragraph","content":[{"text":"ज़रूरी","type":"text","marks":[{"type":"bold"}]},{"text":", हमेशा चालू: आपकी कुकी पसंद याद रखने वाली कुकी (","type":"text"},{"text":"sv_consent","type":"text","marks":[{"type":"code"}]},{"text":", 180 दिन) और, केवल न्यूज़रूम स्टाफ़ के लिए, स्टाफ़ पोर्टल की साइन-इन कुकी। ","type":"text"},{"text":"विश्लेषण","type":"text","marks":[{"type":"bold"}]},{"text":" (Google Analytics, Google Tag Manager, Microsoft Clarity) और ","type":"text"},{"text":"विज्ञापन","type":"text","marks":[{"type":"bold"}]},{"text":" (व्यक्तिगत Google AdSense विज्ञापन, Meta Pixel) केवल आपकी सहमति से। मना करने पर, जहाँ विज्ञापन दिखते हैं, वे आपके पढ़े जा रहे पेज के आधार पर चुने जाते हैं, आपके आधार पर नहीं। आप “Cookie settings” से कभी भी अपनी पसंद बदल सकते हैं।","type":"text"}]}'::jsonb
  AND r."content" #>> '{body,content,25,attrs,anchor}' = 'bachche'
  AND strpos(r."content"::text, 'aboutads.info') = 0;
