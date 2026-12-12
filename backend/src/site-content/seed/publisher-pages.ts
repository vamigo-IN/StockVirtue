import type {
  BlockNode,
  InlineNode,
  ListItemNode,
  ParagraphNode,
  SiteDoc,
  TextNode,
} from '../rich/types';

/**
 * Draft policy pages for Site settings › Publisher, made once as custom-page
 * DRAFTS for the newsroom to review, finish and publish (PublisherPagesSeeder).
 * The slugs are the examples the Publisher tab shows. Written from how the
 * newsroom works today: bylines with author pages, the News Desk byline on
 * automatic copies of a source, the AI label and fact guard, sources named
 * without links, fixes shown by the "Updated" time (correction notes were
 * retired on 6 Nov 2026), retraction notices and labelled prices.
 *
 * "[To fill in: …]" marks what only the owner knows; a page can't be
 * published while one is left (unfinished.ts). People's names, the address
 * and the grievance officer stay on the About page, linked, not copied.
 */

/** The site_config row recording that the drafts were made (once ever). */
export const PUBLISHER_DRAFTS_KEY = 'site_content.publisher_drafts';

export interface PublisherDraft {
  slug: string;
  content: {
    title: string;
    intro: string;
    body: SiteDoc;
    seo: { title: string; description: string; noindex: boolean };
    showUpdated: boolean;
  };
}

type Part = string | InlineNode;

const text = (s: string): TextNode => ({ type: 'text', text: s });
const parts = (list: Part[]): InlineNode[] =>
  list.map((x) => (typeof x === 'string' ? text(x) : x));
const p = (...list: Part[]): ParagraphNode => ({
  type: 'paragraph',
  content: parts(list),
});
const h2 = (anchor: string, title: string): BlockNode => ({
  type: 'heading',
  attrs: { level: 2, anchor },
  content: [text(title)],
});
const ul = (...items: (string | Part[])[]): BlockNode => ({
  type: 'bulletList',
  content: items.map((item): ListItemNode => ({
    type: 'listItem',
    content: [typeof item === 'string' ? p(item) : p(...item)],
  })),
});
const a = (label: string, href: string): TextNode => ({
  type: 'text',
  text: label,
  marks: [{ type: 'link', attrs: { href } }],
});
const doc = (...content: BlockNode[]): SiteDoc => ({ type: 'doc', content });

const page = (
  slug: string,
  title: string,
  intro: string,
  description: string,
  body: SiteDoc,
): PublisherDraft => ({
  slug,
  content: {
    title,
    intro,
    body,
    // An empty title falls back to the page title.
    seo: { title: '', description, noindex: false },
    showUpdated: true,
  },
});

const CONTACT = a('contact form', '/contact');
const ABOUT = a('About page', '/about#the-company');

export const PUBLISHER_DRAFTS: readonly PublisherDraft[] = [
  page(
    'editorial-policy',
    'Editorial policy',
    'How the StockVirtue newsroom chooses, sources, writes and publishes its stories.',
    'How StockVirtue chooses, sources and writes its market news, how we use AI, and how we keep advertising apart from our journalism.',
    doc(
      h2('what-we-cover', 'What we cover'),
      p(
        "StockVirtue's newsroom explains Indian markets for people who invest or are learning to: shares on the NSE and BSE, futures and options, commodities on the MCX, IPOs, company results, and the economic and regulatory news that moves prices.",
      ),
      p(
        "We pick stories by what matters to those readers: what moved the market, why it moved and what it means. We don't write stories to promote a company, a share or a trading product.",
      ),
      h2('bylines', 'Who writes our stories'),
      p(
        'Every story carries the name of the person who wrote it, and the name links to their author page. See ',
        a('our team', '/team'),
        ' for who does what.',
      ),
      p(
        'Short updates that we publish straight from a source whose terms let us publish its text, such as an official press release, carry the byline "StockVirtue News Desk" and name that source.',
      ),
      h2('sources', 'Where our facts come from'),
      p(
        'We report from primary sources wherever we can: stock exchange filings, company results and announcements, regulators such as SEBI and the RBI, government releases and official data. Every story lists its sources by name.',
      ),
      p(
        "We don't copy other publications' stories. If another outlet reports something first, we check it ourselves before we report it, or we say who reported it.",
      ),
      p(
        'Prices and market figures come from exchange data feeds. Every price on the site says whether it is live, delayed or end of day, and the time it is from. We give dates and times in IST.',
      ),
      h2('ai', 'How we use AI'),
      p(
        'Our editors may use AI tools to help with research or a first draft. AI never publishes anything on its own: a person checks the facts and figures against the sources, and an editor approves the story before it goes out.',
      ),
      p(
        'When AI-written text is used in a story, the story says so at the top: "AI tools helped prepare this story. It was approved for publication by the StockVirtue newsroom." Once a story has used AI-written text, the label stays.',
      ),
      h2('not-advice', 'News, not investment advice'),
      p(
        'Our stories explain what happened and why. They are not recommendations to buy, sell or hold any security, and StockVirtue is not registered with SEBI as an investment adviser or research analyst. Read our ',
        a('Risk Disclaimer', '/disclaimer'),
        ' before acting on anything you read here.',
      ),
      h2('independence', 'Independence'),
      p(
        "Advertising pays for part of our work, but advertisers have no say in what we cover or how. Ads are labelled and kept apart from story text. We don't publish paid or sponsored stories; if that ever changes, they will be clearly labelled.",
      ),
      p(
        "StockVirtue also makes a stock market simulator app. We don't write news to promote it, and our stories never tell readers to trade.",
      ),
      h2('updates', 'Updates and corrections'),
      p(
        'Markets move fast, and we update stories as news develops. Each story shows when it was published and, if it has changed since, when it was last updated. See our ',
        a('Corrections policy', '/corrections-policy'),
        ' for how we fix mistakes.',
      ),
      h2('our-other-policies', 'Our other policies'),
      ul(
        [a('Corrections policy', '/corrections-policy')],
        [a('Fact-checking policy', '/fact-checking-policy')],
        [a('Ethics policy', '/ethics-policy')],
        [a('Ownership and funding', '/ownership-and-funding')],
        [a('Our team', '/team')],
        [a('Reader feedback', '/reader-feedback')],
      ),
    ),
  ),

  page(
    'corrections-policy',
    'Corrections policy',
    "We work to get every fact right, and we fix mistakes quickly when we don't. This page explains how to report one and what we do about it.",
    'How to report a mistake in a StockVirtue story, how we correct stories, and what happens when a story has to be withdrawn.',
    doc(
      h2('report-a-mistake', 'Report a mistake'),
      p(
        'If you think a story has a mistake, write to us through our ',
        CONTACT,
        " and paste the story's link. Tell us what is wrong and, if you can, where the correct information can be found.",
      ),
      p(
        'An editor looks at every report, checks it against the sources and replies to you by email.',
      ),
      h2('how-we-correct', 'How we correct a story'),
      p(
        'When a fact is wrong, such as a figure, a name, a date or a quote, we correct the story as soon as we have confirmed the right information. The story then shows the time it was updated.',
      ),
      p(
        "Small fixes that don't change the facts, such as a spelling mistake or a broken link, are made without a separate note.",
      ),
      h2('withdrawn-stories', 'When a story is withdrawn'),
      p(
        "If a story is wrong at its core and a correction can't fix it, we retract it. The story stays online with a notice at the top explaining why it was withdrawn, and it is taken off our story lists.",
      ),
      h2('prices-and-data', 'Prices and market data'),
      p(
        "Prices on the site come from exchange data feeds and say whether they are live, delayed or end of day, with the time they are from. If a price looks wrong, tell us through the contact form and we will check it against the exchange's data.",
      ),
      h2('not-satisfied', 'If you are not satisfied'),
      p(
        "If our reply doesn't settle it, you can complain to our grievance officer, whose name and email are on our ",
        ABOUT,
        '. See ',
        a('Reader feedback', '/reader-feedback'),
        ' for how complaints are handled.',
      ),
    ),
  ),

  page(
    'ethics-policy',
    'Ethics policy',
    'The standards everyone who writes or edits for StockVirtue follows, including our rules on personal trading and conflicts of interest.',
    'The standards StockVirtue journalists follow: accuracy, fairness, independence, and strict rules on personal trading and conflicts of interest.',
    doc(
      h2('our-standards', 'Our standards'),
      p(
        'We aim to be accurate, fair and independent, and to say clearly where our information comes from. We take the Norms of Journalistic Conduct of the Press Council of India as our guide.',
      ),
      h2('accuracy-and-fairness', 'Accuracy and fairness'),
      ul(
        'We report facts we can check, and we say when something is not yet confirmed.',
        'We report allegations as allegations, and we include the response of the company or person concerned when we have it.',
        'We keep news apart from opinion, and label analysis and opinion as such.',
        "Our headlines don't claim more than the story shows.",
      ),
      h2('personal-trading', 'Personal trading and conflicts of interest'),
      p(
        'Market news can move prices, so everyone who writes or edits for us follows these rules:',
      ),
      ul(
        'Nobody trades in a security from the time they start work on a story about it until two trading days after the story is published.',
        "Nobody uses information they learn at work, before it is public, for their own gain or anyone else's.",
        'Anyone who owns shares or other securities of a company they are asked to cover tells the editor, who decides whether someone else should write the story.',
        'Nobody accepts payments, gifts or free trips from companies we cover, or from anyone who wants us to cover something.',
      ),
      h2('advertising', 'Advertising'),
      p(
        "Ads on the site and in the app are served by advertising networks and labelled. Advertisers don't see stories before publication and have no say in what we cover. We don't publish paid stories presented as news.",
      ),
      h2('our-app', 'Our app and our news'),
      p(
        "StockVirtue also makes a stock market simulator app that uses virtual money. Our stories never tell readers to trade, and we don't write news to promote the app.",
      ),
      h2('people-in-the-news', 'People in the news'),
      p(
        "We write about companies, markets, regulators and public officials. We don't publish private individuals' personal details, and we take extra care with stories about people who are not public figures.",
      ),
      h2('raising-a-concern', 'Raising a concern'),
      p(
        'If you think we have fallen short of these standards, tell us through our ',
        CONTACT,
        '. See ',
        a('Reader feedback', '/reader-feedback'),
        ' for how complaints are handled.',
      ),
    ),
  ),

  page(
    'fact-checking-policy',
    'Fact-checking policy',
    'How we check facts, figures and quotes before a story is published, and what happens if a mistake gets through.',
    'How StockVirtue checks figures, quotes and names against primary sources before publishing, including stories prepared with AI tools.',
    doc(
      h2('before-we-publish', 'Before we publish'),
      ul(
        "Figures such as prices, results, percentages and amounts are checked against the original source: the exchange filing, the company's statement or the official data.",
        'We work out calculations, such as a percentage change, again ourselves.',
        'Quotes are checked against the statement, filing or interview they come from.',
        'Names, dates and company details are checked against official records such as exchange listings and company filings.',
        "If a story rests on a single source that isn't official, we say so, or we wait until we can confirm it.",
      ),
      h2('primary-sources', 'The sources we rely on'),
      p(
        'We rely first on primary sources: NSE and BSE filings and announcements, company results and investor presentations, SEBI, the RBI and other regulators, government releases and official statistics. Every story names its sources.',
      ),
      h2('market-data', 'Market data'),
      p(
        'Prices come from exchange data feeds. Each price says whether it is live, delayed or end of day, and the time it is from. Figures in a story are correct as of the time the story gives.',
      ),
      h2('ai-tools', 'Stories prepared with AI tools'),
      p(
        "When AI tools help prepare a story, our software takes out any sentence with a figure that isn't in the source material, and any long passage copied from a source. An editor then checks the story against the sources before approving it, and the story is labelled for readers.",
      ),
      h2('news-desk-updates', 'News Desk updates'),
      p(
        'Some short updates are published automatically from a source whose terms let us publish its text, such as an official press release. They carry the byline "StockVirtue News Desk" and name the source. If one turns out to be wrong, we correct or retract it like any other story.',
      ),
      h2('after-we-publish', 'After we publish'),
      p(
        'If we learn that a story is wrong, we fix it as our ',
        a('Corrections policy', '/corrections-policy'),
        ' describes. You can report a possible mistake through our ',
        CONTACT,
        '.',
      ),
    ),
  ),

  page(
    'ownership-and-funding',
    'Ownership and funding',
    'Who owns StockVirtue, and how we pay for our work.',
    'StockVirtue is published by Vamigo Media (OPC) Pvt. Ltd. in India. Who owns the company, and how the newsroom and the app are funded.',
    doc(
      h2('who-publishes', 'Who publishes StockVirtue'),
      p(
        'StockVirtue, meaning this website, its newsroom and the StockVirtue app for Android, is published by Vamigo Media (OPC) Pvt. Ltd., a one person company registered in India.',
      ),
      p(
        "The company is owned and run by [To fill in: the owner's full name and role].",
      ),
      p(
        "The company's address and other contact details are on our ",
        ABOUT,
        '.',
      ),
      h2('funding', 'How we are funded'),
      p(
        "StockVirtue is free to read and free to use. It is paid for by advertising on the website and in the app, and by the company's own money.",
      ),
      p(
        '[To fill in: confirm that no investor, broker, listed company, political party or government body funds or part-owns StockVirtue, or name any that does.]',
      ),
      h2('advertising-and-journalism', 'Advertising and our journalism'),
      p(
        'Ads are served by advertising networks, labelled, and kept apart from story text. Advertisers have no say in what we cover. See our ',
        a('Ethics policy', '/ethics-policy'),
        '.',
      ),
      h2('our-app', 'Our app'),
      p(
        "The StockVirtue app is a stock market simulator. It uses virtual money only: it doesn't take deposits, place real trades or give investment advice. The company is not a broker and is not registered with SEBI.",
      ),
    ),
  ),

  page(
    'team',
    'Our team',
    "The people who write and edit StockVirtue's news, and who is responsible for what.",
    'Meet the StockVirtue newsroom: the editor responsible for our journalism, our writers, and who handles corrections and complaints.',
    doc(
      h2('editor', 'Editor'),
      p(
        "[To fill in: the editor's name, with two or three lines about their experience.] The editor decides what we publish and is responsible for our standards and corrections.",
      ),
      h2('writers', 'Writers'),
      p(
        "[To fill in: each writer's name, with a line about their background and what they cover.]",
      ),
      p(
        'Each writer has an author page, linked from their byline, that lists their stories.',
      ),
      h2('news-desk', 'StockVirtue News Desk'),
      p(
        'Stories with the byline "StockVirtue News Desk" are short updates published from official releases and other sources whose terms let us publish their text. The editor is responsible for them in the same way as for every other story.',
      ),
      h2('grievance-officer', 'Grievance officer'),
      p(
        'Complaints about our content go to our grievance officer, named on our ',
        ABOUT,
        '. See ',
        a('Reader feedback', '/reader-feedback'),
        ' for how complaints are handled.',
      ),
      h2('contact-the-newsroom', 'Contact the newsroom'),
      p('Write to the newsroom through our ', CONTACT, '.'),
    ),
  ),

  page(
    'reader-feedback',
    'Reader feedback',
    'How to reach the newsroom, what we do with what you tell us, and how complaints about our content are handled.',
    'How to send StockVirtue feedback, story ideas or corrections, how we use reader feedback, and how complaints about our content are handled.',
    doc(
      h2('how-to-reach-us', 'How to reach us'),
      p(
        'Use our ',
        CONTACT,
        " for a question about a story, a suggestion, a story idea or a mistake you have spotted. If it's about a particular story, paste its link.",
      ),
      h2('what-we-do-with-feedback', 'What we do with your feedback'),
      ul(
        'An editor reads every message about our journalism and replies by email.',
        [
          'Reports of mistakes are checked against the sources, and confirmed mistakes are fixed as our ',
          a('Corrections policy', '/corrections-policy'),
          ' describes.',
        ],
        "Readers' questions and story ideas help us decide what to explain next.",
      ),
      h2('complaints', 'Complaints about our content'),
      p(
        "If you think something we published is wrong, unfair or harmful, and our reply hasn't settled it, write to our grievance officer. Their name and email are on our ",
        ABOUT,
        '.',
      ),
      p(
        'We acknowledge a complaint within 24 hours and aim to decide it within 15 days. We will tell you what we decided and why.',
      ),
      h2('your-data', 'Your data'),
      p(
        'To get a copy of your data, correct it or delete it, use the ',
        a('privacy requests form', '/privacy/requests'),
        '.',
      ),
    ),
  ),
];
