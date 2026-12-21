/// Enum lifted out of the notifications feature so the core preferences
/// module can reference it without creating a feature ↔ core cycle.
library;

enum AppNotificationKind {
  orderPlaced,
  orderFilled,
  orderCancelled,
  orderRejected,
  priceAlert,
  positionAutoSquare,
  expirySettlement,
  info,

  /// The daily trade summary (server kind 'trade-summary'): its inbox item
  /// opens the Daily summary screen. Turned on and off in Settings › Daily
  /// trade summary, not with a mute.
  tradeSummary,

  /// A stock held split, gave bonus shares or paid a dividend.
  corporateAction,

  /// The weekly report card (server kind 'report-card'): its inbox item
  /// opens the week's card. Turned on and off in Settings › Weekly report
  /// card, not with a mute.
  reportCard,
}
