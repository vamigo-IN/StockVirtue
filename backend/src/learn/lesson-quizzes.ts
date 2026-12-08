/**
 * The Trading Academy's quick quizzes, one per lesson (owner, 8 Dec 2026:
 * pass a lesson's quiz to earn a bonus). They used to sit inside the app's
 * lesson cards; the server now serves and grades them, so the answers never
 * leave the server with a quiz, and a bonus is paid only for a pass the server
 * checked. (The app still carries its old cards, answers included, only to
 * grade on the phone against a server without these quizzes: no bonus there.)
 * Lesson ids match lesson-catalog.ts and the app's lesson_definitions.dart.
 * Content moved over word for word on 8 Dec 2026.
 */

export interface QuizQuestion {
  question: string;
  options: readonly string[];
  /** Index into options. */
  answer: number;
  /** Why the answer is right; shown once the quiz is passed. */
  why: string;
}

export interface LessonQuiz {
  /** The lesson's title in the app (wallet notes, the admin console). */
  title: string;
  questions: readonly QuizQuestion[];
}

export const LESSON_QUIZZES: Readonly<Record<string, LessonQuiz>> = {
  candles: {
    title: 'Candlestick basics',
    questions: [
      {
        question:
          'A daily candle has open ₹100, high ₹105, low ₹92, close ₹103. What colour is it and what is the lower wick length?',
        options: [
          'Red, 8 rupees',
          'Green, 8 rupees',
          'Green, 2 rupees',
          'Red, 2 rupees',
        ],
        answer: 1,
        why: 'Close > open → green. Lower wick = open − low = 100 − 92 = 8.',
      },
      {
        question:
          'A doji forming at the top of a long uptrend most often signals what?',
        options: [
          'Continuation of the uptrend',
          'A trend reversal or consolidation',
          'Higher volume tomorrow',
          'Nothing — dojis are noise',
        ],
        answer: 1,
        why: 'A doji is indecision. At an extreme, it warns the trend may be losing steam.',
      },
    ],
  },
  sr: {
    title: 'Support & resistance',
    questions: [
      {
        question:
          'Spot showed strong support at ₹450 four times. Today it closes at ₹442 on heavy volume. The most likely next move is:',
        options: [
          'Bounce immediately back above ₹450',
          'Test ₹450 from below as new resistance',
          'Resume the uptrend with no change in behaviour',
          'Climb above ₹500 by tomorrow',
        ],
        answer: 1,
        why: 'Broken support becomes resistance. Price often retests it before committing to the new direction.',
      },
    ],
  },
  rsi: {
    title: 'RSI',
    questions: [
      {
        question:
          'A stock has been in a strong uptrend for two months. Today RSI = 78. What is the best read?',
        options: [
          'Short immediately — overbought',
          'Momentum is strong; the trend may continue, but watch for divergence before fading',
          'RSI is irrelevant in trends',
          'Buy more — overbought always means another leg up',
        ],
        answer: 1,
        why: 'Overbought ≠ sell. In a strong trend RSI can stay > 70 for a long time; combine with divergence or price structure.',
      },
    ],
  },
  macd: {
    title: 'MACD',
    questions: [
      {
        question:
          'MACD line crosses above the Signal line, and both are comfortably above the zero line. This typically suggests:',
        options: [
          'Confirmed downtrend',
          'Reversal of an existing downtrend',
          'Strengthening of an existing uptrend',
          'Nothing — MACD is unreliable',
        ],
        answer: 2,
        why: 'Bullish crossover above zero = the trend is up AND momentum is accelerating. High-quality continuation signal.',
      },
    ],
  },
  mindset: {
    title: 'Mind games',
    questions: [
      {
        question:
          'You took a loss this morning and immediately doubled your next position size to "win it back". Which bias is this?',
        options: [
          'Confirmation bias',
          'Revenge trading driven by loss aversion',
          'Recency bias',
          'Survivorship bias',
        ],
        answer: 1,
        why: "Classic revenge trading. The emotional pain of the loss overrides your system's position sizing — the most reliable way amateurs blow up.",
      },
    ],
  },
  what_is_stock: {
    title: 'What is a stock?',
    questions: [
      {
        question:
          'When you buy a share of a company, what do you actually own?',
        options: [
          'A loan the company must repay you with interest',
          'A small piece of ownership in the company',
          'A guarantee that the price will rise',
          'A fixed monthly income from the company',
        ],
        answer: 1,
        why: 'A share represents part-ownership of the business — not a loan, not a price guarantee, and not a fixed income.',
      },
      {
        question:
          "In the short term, what most directly sets a stock's price on the exchange?",
        options: [
          "The company's CEO announcing a target price",
          'A government-fixed rate for each stock',
          'The balance of buyers and sellers (demand and supply)',
          'The number of employees the company has',
        ],
        answer: 2,
        why: 'Prices are set by what buyers and sellers agree to trade at — i.e. demand and supply. Earnings and news matter because they change that demand and supply.',
      },
    ],
  },
  exchanges_indices: {
    title: 'Exchanges & indices',
    questions: [
      {
        question: 'What does an index like the NIFTY 50 actually measure?',
        options: [
          'The price of a single chosen stock',
          'The combined movement of a basket of stocks',
          'The total money held by the NSE',
          'The interest rate set by the RBI',
        ],
        answer: 1,
        why: 'An index tracks a basket of stocks and summarises their combined movement — it is not the price of any one company.',
      },
      {
        question: 'Which statement is correct about the SENSEX and NIFTY 50?',
        options: [
          'SENSEX tracks 30 BSE companies; NIFTY 50 tracks 50 NSE companies',
          'Both track exactly the same 50 companies',
          'SENSEX is a single stock; NIFTY 50 is an exchange',
          'NIFTY 50 tracks only banking stocks',
        ],
        answer: 0,
        why: 'The SENSEX is the 30-stock BSE index and the NIFTY 50 is the 50-stock NSE index. BANK NIFTY is the banking-only index.',
      },
    ],
  },
  market_cap: {
    title: 'Market cap tiers',
    questions: [
      {
        question: "How is a company's market cap calculated?",
        options: [
          'Share price minus its debt',
          'Share price × total number of shares',
          'Yearly profit × 10',
          'Number of shares ÷ share price',
        ],
        answer: 1,
        why: "Market cap = share price × total shares outstanding, which reflects the market's valuation of the entire company.",
      },
      {
        question: 'Compared with large-caps, small-cap stocks generally are:',
        options: [
          'Safer and less volatile',
          'Guaranteed to grow faster',
          'More volatile and higher risk',
          'Always part of the NIFTY 50',
        ],
        answer: 2,
        why: 'Small-caps tend to be more volatile and carry higher risk (with potentially higher reward), whereas large-caps are typically more stable.',
      },
    ],
  },
  sector_it: {
    title: 'IT & tech',
    questions: [
      {
        question:
          'An Indian IT firm earns mostly in US dollars. All else equal, what usually happens to its rupee profits when the rupee weakens against the dollar?',
        options: [
          'Profits fall, because exports become less competitive',
          'Profits rise, because each dollar converts into more rupees',
          'Profits are unaffected by the currency rate',
        ],
        answer: 1,
        why: 'Revenue is in dollars but reported in rupees, so a weaker rupee means each dollar is worth more rupees — boosting reported profit.',
      },
      {
        question:
          'Which of these is the largest Indian IT-services company by revenue?',
        options: ['Wipro', 'Tech Mahindra', 'TCS', 'HCL Technologies'],
        answer: 2,
        why: "TCS (Tata Consultancy Services) is India's largest IT-services firm; the others are major peers but smaller.",
      },
    ],
  },
  sector_banking: {
    title: 'Banks & financials',
    questions: [
      {
        question: "A bank's 'Net Interest Margin' mainly comes from which gap?",
        options: [
          'Between the price it buys and sells shares at',
          'Between the rate it earns on loans and the rate it pays on deposits',
          'Between its income and its staff salaries',
        ],
        answer: 1,
        why: 'Banks borrow cheap (deposits) and lend dearer (loans); that interest-rate spread is the Net Interest Margin.',
      },
      {
        question: 'Bajaj Finance is best described as which type of lender?',
        options: [
          'A public sector bank',
          'A central bank',
          'An NBFC focused on consumer finance',
        ],
        answer: 2,
        why: 'Bajaj Finance is a Non-Banking Financial Company; it lends (e.g. consumer finance) but does not take ordinary savings deposits like a bank.',
      },
    ],
  },
  sector_fmcg: {
    title: 'FMCG & consumer',
    questions: [
      {
        question: "Why are FMCG stocks often called 'defensive'?",
        options: [
          'Because their products are expensive luxury items',
          'Because demand for everyday essentials stays relatively steady even in a slowdown',
          'Because they are owned mainly by the government',
        ],
        answer: 1,
        why: 'People keep buying daily essentials like soap and biscuits regardless of the economic cycle, giving FMCG firms steadier demand.',
      },
      {
        question:
          "Which company's business spans cigarettes, packaged foods AND hotels?",
        options: ['Nestlé India', 'Britannia', 'ITC', 'Hindustan Unilever'],
        answer: 2,
        why: 'ITC is a diversified conglomerate with cigarettes, an FMCG foods business, and a hotels division.',
      },
    ],
  },
  sector_auto: {
    title: 'Autos',
    questions: [
      {
        question: "Why is the auto sector described as 'cyclical'?",
        options: [
          'Because vehicles run in cycles of two and four wheels',
          'Because demand rises and falls with the economy, interest rates and incomes',
          'Because demand is steady regardless of economic conditions',
        ],
        answer: 1,
        why: 'Vehicles are big, deferrable purchases often bought on loans, so demand swings with the economic cycle and interest rates.',
      },
      {
        question: 'Which company owns the Royal Enfield motorcycle brand?',
        options: [
          'Hero MotoCorp',
          'Bajaj Auto',
          'Eicher Motors',
          'Mahindra & Mahindra',
        ],
        answer: 2,
        why: 'Eicher Motors owns Royal Enfield; Bajaj Auto and Hero MotoCorp are the other major two-wheeler players.',
      },
    ],
  },
  sector_energy: {
    title: 'Energy, metals & pharma',
    questions: [
      {
        question:
          'Why are steel companies like Tata Steel considered cyclical?',
        options: [
          'Because steel demand never changes year to year',
          'Because their profits swing with globally-set metal prices and demand',
          'Because steel is mainly an export-only business with fixed prices',
        ],
        answer: 1,
        why: 'Steel is a global commodity; producers earn more when world prices are high and less when they fall, creating boom-and-bust cycles.',
      },
      {
        question: "Which of these sectors is generally the most 'defensive'?",
        options: [
          'Steel and aluminium (metals)',
          'Pharmaceuticals',
          'Crude oil exploration',
        ],
        answer: 1,
        why: 'Medicine demand stays steady through economic ups and downs, making pharma defensive, unlike commodity-price-driven metals and oil.',
      },
    ],
  },
  order_types: {
    title: 'Market, limit & stop',
    questions: [
      {
        question:
          "You want to buy a stock but only if you can get it at ₹980 or cheaper, and you're fine waiting. Which order fits?",
        options: ['Market order', 'Limit order at ₹980', 'Stop-loss at ₹980'],
        answer: 1,
        why: 'A limit buy at ₹980 fills only at ₹980 or lower, giving you price control while you wait — exactly what you asked for. A market order ignores price, and a stop-loss is for triggering an exit, not setting a buy price.',
      },
      {
        question: 'What is the main purpose of a stop-loss order?',
        options: [
          'To guarantee you buy at the lowest price of the day',
          'To fill instantly no matter the price',
          'To automatically trigger an exit once price crosses a set level, capping losses',
        ],
        answer: 2,
        why: 'A stop-loss stays inactive until the price hits your trigger, then it sends an order — its job is to limit a loss (or lock a gain) without you watching, not to chase the lowest price or fill instantly.',
      },
    ],
  },
  product_types: {
    title: 'Intraday vs delivery',
    questions: [
      {
        question:
          'You buy a stock as INTRADAY (MIS) in the morning but get busy and never close it. What typically happens?',
        options: [
          'It rolls over and becomes a long-term delivery holding',
          'The broker auto-squares off the position before the market closes',
          'Nothing — it stays open until you sell it tomorrow',
        ],
        answer: 1,
        why: "An intraday (MIS) position must be closed the same day, so if you don't act, the broker automatically squares it off before close — you can't carry it forward like a delivery holding.",
      },
      {
        question:
          'Which is generally true about delivery (CNC) versus intraday (MIS)?',
        options: [
          'Delivery forces you to sell the same day; intraday lets you hold for years',
          'Delivery means you own the shares with no auto-square-off; intraday is same-day with extra leverage',
          'Both settle T+1 and both auto-square-off at end of day',
        ],
        answer: 1,
        why: 'With delivery (CNC) you own the shares, settle T+1, and face no forced exit, so you can hold long term. Intraday (MIS) is same-day only with auto-square-off and usually lower margin (more leverage).',
      },
    ],
  },
  futures_basics: {
    title: 'Futures basics',
    questions: [
      {
        question:
          'One NIFTY futures lot is 50 units and the index is at 22,000. The full contract value is ₹11,00,000, but your broker only blocks ₹1,65,000 as margin to take the position. What does this illustrate?',
        options: [
          'There are no fees on futures',
          'Leverage — a small margin controls a much larger position, amplifying gains and losses',
          'You only ever risk the ₹1,65,000 and nothing more',
          'Futures are safer than buying the index ETF',
        ],
        answer: 1,
        why: 'Paying ₹1,65,000 to control ₹11,00,000 is leverage of about 6.7x. The same percentage move is magnified on your margin — that cuts both ways, which is why futures carry higher risk.',
      },
    ],
  },
  options_basics: {
    title: 'Calls & puts',
    questions: [
      {
        question:
          'You expect RELIANCE to FALL over the next week and want a position where your maximum loss is just the premium paid. Which option do you buy?',
        options: [
          'A RELIANCE CALL (CE), because calls profit when price falls',
          'A RELIANCE PUT (PE), because puts give the right to sell and gain value as the stock falls',
          'Either one — calls and puts behave the same',
          'Neither; you must sell a futures lot instead',
        ],
        answer: 1,
        why: 'A PUT (PE) is the right to SELL at the strike, so it gains value when the underlying falls. Buying it caps your loss at the premium, while a CALL (CE) is the right to buy and would profit on a rise.',
      },
    ],
  },
};
