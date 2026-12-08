/// Where the app can show an ad. The ids match the server's AD_PLACES
/// (backend/src/app-ads/app-ads.config.ts): on the admin App ads page the
/// owner picks banner, native or off for each place.
///
/// Screens with no place never show an ad, as AdMob's policies require:
/// sign-in and other screens without content, legal and account forms,
/// order tickets (an ad beside Buy/Sell invites accidental taps), the lesson
/// reader and quiz, search, and other websites' articles.
abstract final class AdPlaces {
  // Inline: inside a screen's scrolling content.
  static const homeNews = 'home_news';
  static const homeIpo = 'home_ipo';
  static const portfolioCash = 'portfolio_cash';
  static const portfolioEnd = 'portfolio_end';
  static const ordersList = 'orders_list';
  static const rooms = 'rooms';
  static const stock = 'stock';
  static const watchlist = 'watchlist';

  /// Between a story's paragraphs, as often as the admin set (storyEvery,
  /// storyMax).
  static const storyInline = 'story_inline';

  /// Between the stories on the All news screen, after every newsListEvery
  /// stories.
  static const newsList = 'news_list';

  // Bottom: a banner anchored under the screen.
  static const story = 'story';
  static const news = 'news';
  static const ipo = 'ipo';
  static const indices = 'indices';
  static const commodities = 'commodities';
  static const scanners = 'scanners';
  static const marketCalendar = 'market_calendar';
  static const fno = 'fno';
  static const optionChain = 'option_chain';
  static const leaderboard = 'leaderboard';
  static const room = 'room';
  static const academy = 'academy';
  static const achievements = 'achievements';
  static const glossary = 'glossary';
  static const notifications = 'notifications';
  static const tradeSummary = 'trade_summary';
  static const portfolioHistory = 'portfolio_history';
  static const analytics = 'analytics';
  static const sectorHeatmap = 'sector_heatmap';
  static const profile = 'profile';
}
