import {
  Activity,
  ArrowLeftRight,
  Brain,
  Calculator,
  Car,
  ChartBar,
  ChartCandlestick,
  ChartLine,
  ChartNoAxesCombined,
  ChartPie,
  Clock,
  Cpu,
  Flame,
  Gauge,
  GraduationCap,
  IndianRupee,
  Landmark,
  Layers,
  Lightbulb,
  Network,
  Newspaper,
  Percent,
  Receipt,
  Rows3,
  Ruler,
  Scale,
  Shield,
  ShoppingBasket,
  Split,
  Timer,
  TrendingDown,
  TrendingUp,
  Trophy,
  Zap,
  type LucideIcon,
} from 'lucide-react';

/**
 * The app's lesson icons (backend ACADEMY_ICONS, academy_icons.dart) as
 * the website's nearest glyphs. A name it doesn't know gets a graduation
 * cap, as in the app.
 */
const ICONS: Record<string, LucideIcon> = {
  account_balance: Landmark,
  account_balance_outlined: Landmark,
  account_tree_outlined: Network,
  auto_graph: ChartNoAxesCombined,
  bar_chart: ChartBar,
  bolt: Zap,
  calculate_outlined: Calculator,
  call_split: Split,
  candlestick_chart: ChartCandlestick,
  compare_arrows: ArrowLeftRight,
  currency_rupee: IndianRupee,
  directions_car_outlined: Car,
  emoji_events_outlined: Trophy,
  event_repeat: Clock,
  gavel: Scale,
  horizontal_split: Rows3,
  insights: Activity,
  lightbulb_outline: Lightbulb,
  local_fire_department_outlined: Flame,
  memory: Cpu,
  menu_book_outlined: GraduationCap,
  newspaper: Newspaper,
  percent: Percent,
  pie_chart_outline: ChartPie,
  psychology_outlined: Brain,
  receipt_long_outlined: Receipt,
  savings_outlined: IndianRupee,
  shield_outlined: Shield,
  shopping_basket_outlined: ShoppingBasket,
  show_chart: ChartLine,
  speed: Gauge,
  stacked_line_chart: Layers,
  straighten: Ruler,
  swap_vert: ArrowLeftRight,
  timeline: ChartLine,
  timer_outlined: Timer,
  trending_down: TrendingDown,
  trending_up: TrendingUp,
  tune: Gauge,
};

/** A lesson's icon on a soft square of its colour. Decorative. */
export function LessonIcon({
  icon,
  tint,
  size = 40,
  className,
}: {
  icon: string;
  tint: string;
  size?: number;
  className?: string;
}) {
  const Glyph = ICONS[icon] ?? GraduationCap;
  const colour = /^#[0-9a-f]{6}$/i.test(tint) ? tint : '#0B7A4B';
  return (
    <span
      aria-hidden="true"
      className={className}
      style={{
        display: 'inline-flex',
        flex: 'none',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.28),
        // The tint is a picked colour (often light): a soft fill of it, with
        // the glyph in ink-toned colour mix so it reads on white.
        background: `color-mix(in srgb, ${colour} 16%, white)`,
        color: `color-mix(in srgb, ${colour} 62%, #0B1A13)`,
      }}
    >
      <Glyph size={Math.round(size * 0.5)} strokeWidth={2} />
    </span>
  );
}
