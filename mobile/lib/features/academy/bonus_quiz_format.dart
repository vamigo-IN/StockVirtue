import 'package:material_ui/material_ui.dart';

import '../../core/app_front.dart';
import '../../core/money_format.dart';

/// ₹1,00,000
String quizRupees(int amount) => formatInr(amount.toDouble(), decimals: 0);

/// 42 s · 3 min · 3 min 05 s
String quizDuration(int ms) {
  final s = (ms / 1000).round();
  if (s < 60) return '$s s';
  final m = s ~/ 60;
  final r = s % 60;
  return r == 0 ? '$m min' : '$m min ${r.toString().padLeft(2, '0')} s';
}

/// Time left, to the second: 2 d 04:12:05 · 3:12:05 · 12:05 · 0:42
String countdownText(Duration left) {
  if (left.isNegative) return '0:00';
  String two(int n) => n.toString().padLeft(2, '0');
  final s = two(left.inSeconds % 60);
  if (left.inHours < 1) return '${left.inMinutes}:$s';
  final m = two(left.inMinutes % 60);
  if (left.inDays < 1) return '${left.inHours}:$m:$s';
  return '${left.inDays} d ${two(left.inHours % 24)}:$m:$s';
}

const _days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/// Tue 9 Dec, 6:00 pm (the phone's time).
String quizWhen(DateTime at) {
  final t = at.toLocal();
  final hour = t.hour % 12 == 0 ? 12 : t.hour % 12;
  final minute = t.minute.toString().padLeft(2, '0');
  final half = t.hour < 12 ? 'am' : 'pm';
  return '${_days[t.weekday - 1]} ${t.day} ${_months[t.month - 1]}, '
      '$hour:$minute $half';
}

/// 1st · 2nd · 3rd · 4th · 11th · 21st
String ordinal(int n) {
  final teen = n % 100 >= 11 && n % 100 <= 13;
  final suffix = teen
      ? 'th'
      : switch (n % 10) {
          1 => 'st',
          2 => 'nd',
          3 => 'rd',
          _ => 'th',
        };
  return '$n$suffix';
}

/// Rebuilds every second with the time left until [target] by the
/// server's clock ([offset]: see clockOffset), and calls [onDone] once when
/// it runs out.
class ServerCountdown extends StatefulWidget {
  const ServerCountdown({
    super.key,
    required this.target,
    required this.offset,
    required this.builder,
    this.onDone,
  });

  final DateTime target;
  final Duration offset;
  final Widget Function(BuildContext context, Duration left) builder;
  final VoidCallback? onDone;

  @override
  State<ServerCountdown> createState() => _ServerCountdownState();
}

class _ServerCountdownState extends State<ServerCountdown> {
  FrontTimer? _timer;
  bool _done = false;

  Duration get _left =>
      widget.target.difference(DateTime.now().add(widget.offset));

  @override
  void initState() {
    super.initState();
    _timer = FrontTimer(const Duration(seconds: 1), _tick);
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
  }

  @override
  void didUpdateWidget(ServerCountdown old) {
    super.didUpdateWidget(old);
    if (old.target != widget.target) _done = false;
  }

  void _tick() {
    if (!mounted) return;
    setState(() {});
    _check();
  }

  void _check() {
    if (!mounted || _done || _left > Duration.zero) return;
    _done = true;
    widget.onDone?.call();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.builder(context, _left);
}
