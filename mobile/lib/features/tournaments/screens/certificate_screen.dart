import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/app_native.dart';
import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../core/picture.dart';
import '../../../data/models/tournament.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../certificate_words.dart';
import '../tournaments_repository.dart';
import '../widgets/certificate_paper.dart';
import '../widgets/result_card.dart';

/// How long the organizer's logo may take. After that the certificate
/// carries their name instead.
const _logoWait = Duration(seconds: 8);

/// The person's certificate from a tournament that ended, and the same
/// result as a card for a chat or a status: to see, share, or keep in the
/// phone's gallery. The name on it can be corrected a few times.
class CertificateScreen extends ConsumerStatefulWidget {
  const CertificateScreen({super.key, required this.t, required this.c});

  final TournamentSummary t;
  final TournamentCertificate c;

  @override
  ConsumerState<CertificateScreen> createState() => _CertificateScreenState();
}

class _CertificateScreenState extends ConsumerState<CertificateScreen> {
  final _paperKey = GlobalKey();
  final _cardKey = GlobalKey();

  late TournamentCertificate _c = widget.c;

  /// The result card is showing, not the certificate.
  bool _card = false;

  /// The organizer's logo once it has loaded.
  ImageProvider? _logo;
  bool _askedLogo = false;

  /// The drawing is complete: its logo is in, or given up on.
  bool _ready = false;
  bool _canSave = false;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    unawaited(
      canSavePicture().then((can) {
        if (mounted && can) setState(() => _canSave = true);
      }),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_askedLogo) return;
    _askedLogo = true;
    unawaited(_loadLogo());
  }

  Future<void> _loadLogo() async {
    final url = widget.t.organizer.logoUrl;
    if (url != null) {
      final logo = NetworkImage(url);
      var loaded = true;
      await precacheImage(
        logo,
        context,
        onError: (_, _) => loaded = false,
      ).timeout(_logoWait, onTimeout: () => loaded = false);
      if (loaded) _logo = logo;
    }
    if (mounted) setState(() => _ready = true);
  }

  /// Asks for the name; false when it was left as it is.
  Future<bool> _editName() async {
    final fresh = await showModalBottomSheet<TournamentCertificate>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _NameSheet(tournamentId: widget.t.id, c: _c),
    );
    if (fresh == null || !mounted) return false;
    setState(() => _c = fresh);
    ref.invalidate(tournamentDetailProvider(widget.t.id));
    return true;
  }

  /// Makes the picture that's showing and hands it to [use], which answers
  /// what to tell the person, if anything.
  Future<void> _withPicture(
    Future<String?> Function(Uint8List png, String file) use,
  ) async {
    if (_busy || !_ready) return;
    if (_c.name == null && !await _editName()) return;
    if (!mounted) return;
    setState(() => _busy = true);
    String? said;
    try {
      // A name given just now is drawn in the next frame.
      await WidgetsBinding.instance.endOfFrame;
      final png = await pictureOf(_card ? _cardKey : _paperKey);
      said = await use(
        png,
        certificateFileName(_card ? 'result' : 'certificate', widget.t),
      );
    } catch (e) {
      debugPrint('Certificate picture failed: $e');
      said = 'Couldn’t make the picture. Please try again.';
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (said != null) _say(said);
  }

  Future<String?> _share(Uint8List png, String file) async {
    await SharePlus.instance.share(
      ShareParams(
        files: [XFile.fromData(png, name: file, mimeType: 'image/png')],
        fileNameOverrides: [file],
        subject: 'My certificate: ${widget.t.name}',
        text: certificateMessage(widget.t, _c),
      ),
    );
    return null;
  }

  Future<String?> _save(Uint8List png, String file) async =>
      await savePicture(png, file)
      ? 'Saved in your gallery, under Pictures › StockVirtue.'
      : 'Couldn’t save it. Use Share instead.';

  void _say(String text) => ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));

  Future<void> _openPage() async {
    final ok = await launchUrl(
      Uri.parse(_c.url),
      mode: LaunchMode.externalApplication,
    ).catchError((_) => false);
    if (!ok && mounted) _say('Couldn’t open the page.');
  }

  void _copyLink() {
    unawaited(Clipboard.setData(ClipboardData(text: _c.url)));
    _say('Link copied');
  }

  Widget get _drawing => _card
      ? ResultCard(t: widget.t, c: _c, logo: _logo)
      : CertificatePaper(t: widget.t, c: _c, logo: _logo);

  void _enlarge() {
    unawaited(
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          fullscreenDialog: true,
          builder: (_) => _FullView(sideways: !_card, child: _drawing),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurface.withValues(alpha: 0.65);
    final size = _card ? ResultCard.size : CertificatePaper.size;
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Certificate',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      // Not a lazy list: the drawing has to stay built to be turned into a
      // picture while someone has scrolled past it.
      body: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          16,
          12,
          16,
          32 + MediaQuery.paddingOf(context).bottom,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: false, label: Text('Certificate')),
                ButtonSegment(value: true, label: Text('Result card')),
              ],
              selected: {_card},
              showSelectedIcon: false,
              onSelectionChanged: _busy
                  ? null
                  : (v) => setState(() => _card = v.first),
            ),
            const SizedBox(height: 16),
            Center(
              child: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: _card ? 340 : 720),
                child: Container(
                  foregroundDecoration: BoxDecoration(
                    border: Border.all(color: context.market.cardBorder),
                  ),
                  child: AspectRatio(
                    aspectRatio: size.aspectRatio,
                    child: _ready
                        ? GestureDetector(
                            onTap: _enlarge,
                            child: FittedBox(
                              child: RepaintBoundary(
                                key: _card ? _cardKey : _paperKey,
                                child: _drawing,
                              ),
                            ),
                          )
                        : const Center(
                            child: SizedBox(
                              width: 24,
                              height: 24,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            ),
                          ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 8),
            Text(
              'Tap it to see it larger.',
              textAlign: TextAlign.center,
              style: theme.textTheme.bodySmall?.copyWith(color: muted),
            ),
            const SizedBox(height: 16),
            _actions(),
            const SizedBox(height: 20),
            _nameCard(theme, muted),
            const SizedBox(height: 12),
            AppCard(
              radius: AppRadius.md,
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 6),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Anyone can check it',
                    style: theme.textTheme.titleSmall,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'The QR code opens its page on our website, with this '
                    'name and result. So does the code ${_c.code}, typed '
                    'in there.',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: muted,
                      height: 1.45,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Wrap(
                    spacing: 8,
                    children: [
                      TextButton.icon(
                        style: _flat,
                        onPressed: _openPage,
                        icon: const Icon(Icons.open_in_new_rounded, size: 18),
                        label: const Text('Open the page'),
                      ),
                      TextButton.icon(
                        style: _flat,
                        onPressed: _copyLink,
                        icon: const Icon(Icons.link_rounded, size: 18),
                        label: const Text('Copy link'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  static final _flat = TextButton.styleFrom(
    padding: const EdgeInsets.symmetric(horizontal: 6),
  );

  Widget _actions() {
    final enabled = _ready && !_busy;
    final share = FilledButton.icon(
      style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
      onPressed: enabled ? () => _withPicture(_share) : null,
      icon: const Icon(Icons.share_rounded, size: 20),
      label: const Text('Share'),
    );
    if (!_canSave) return share;
    return Row(
      children: [
        Expanded(child: share),
        const SizedBox(width: 12),
        Expanded(
          child: OutlinedButton.icon(
            style: OutlinedButton.styleFrom(
              minimumSize: const Size.fromHeight(48),
            ),
            onPressed: enabled ? () => _withPicture(_save) : null,
            icon: const Icon(Icons.download_rounded, size: 20),
            label: const Text('Save'),
          ),
        ),
      ],
    );
  }

  Widget _nameCard(ThemeData theme, Color muted) {
    final name = _c.name;
    final left = _c.nameChangesLeft;
    return AppCard(
      radius: AppRadius.md,
      padding: const EdgeInsets.fromLTRB(16, 12, 8, 12),
      borderColor: name == null
          ? context.market.warning.withValues(alpha: 0.5)
          : null,
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  name == null ? 'Your name isn’t on it yet' : 'Name on it',
                  style: theme.textTheme.bodySmall?.copyWith(color: muted),
                ),
                const SizedBox(height: 2),
                Text(
                  name ?? 'Add the name it should carry',
                  style: theme.textTheme.titleSmall,
                ),
                if (name != null && left == 0) ...[
                  const SizedBox(height: 4),
                  Text(
                    'It can’t be changed any more. If it’s wrong, write to '
                    'support@stockvirtue.com.',
                    style: theme.textTheme.bodySmall?.copyWith(color: muted),
                  ),
                ],
              ],
            ),
          ),
          if (name == null || left > 0)
            TextButton(
              onPressed: _busy ? null : _editName,
              child: Text(name == null ? 'Add' : 'Change'),
            ),
        ],
      ),
    );
  }
}

/// The drawing on the whole screen, a certificate turned on its side: pinch
/// to look closer.
class _FullView extends StatelessWidget {
  const _FullView({required this.sideways, required this.child});

  final bool sideways;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final turn =
        sideways && MediaQuery.orientationOf(context) == Orientation.portrait;
    return Scaffold(
      backgroundColor: Colors.black,
      body: Stack(
        children: [
          Positioned.fill(
            child: InteractiveViewer(
              maxScale: 5,
              child: SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: RotatedBox(
                    quarterTurns: turn ? 1 : 0,
                    child: FittedBox(child: child),
                  ),
                ),
              ),
            ),
          ),
          SafeArea(
            child: Align(
              alignment: Alignment.topLeft,
              child: Padding(
                padding: const EdgeInsets.all(8),
                child: IconButton.filled(
                  style: IconButton.styleFrom(
                    backgroundColor: Colors.black.withValues(alpha: 0.6),
                    foregroundColor: Colors.white,
                  ),
                  tooltip: 'Close',
                  onPressed: () => Navigator.of(context).pop(),
                  icon: const Icon(Icons.close_rounded),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The name on the certificate: pops with the certificate the server sends
/// back.
class _NameSheet extends ConsumerStatefulWidget {
  const _NameSheet({required this.tournamentId, required this.c});

  final String tournamentId;
  final TournamentCertificate c;

  @override
  ConsumerState<_NameSheet> createState() => _NameSheetState();
}

class _NameSheetState extends ConsumerState<_NameSheet> {
  late final _name = TextEditingController(text: widget.c.name);
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final name = _name.text.trim();
    if (name.length < 2) {
      setState(() => _error = 'Enter your full name.');
      return;
    }
    if (name == widget.c.name) {
      Navigator.of(context).pop();
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final fresh = await ref
          .read(tournamentsRepositoryProvider)
          .renameCertificate(widget.tournamentId, name);
      if (mounted) Navigator.of(context).pop(fresh);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = friendlyError(e);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final first = widget.c.name == null;
    final left = widget.c.nameChangesLeft;
    final rule = first
        ? 'You can correct it $left times later.'
        : left == 1
        ? 'This is the last time you can change it.'
        : 'You can change it $left more times.';
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          20,
          8,
          20,
          20 + MediaQuery.paddingOf(context).bottom,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              first ? 'Which name goes on it?' : 'Change the name on it',
              style: theme.textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              'Write it as on your college or work ID. $rule Your name in the '
              'app stays as it is.',
              style: theme.textTheme.bodySmall?.copyWith(
                height: 1.45,
                color: theme.colorScheme.onSurface.withValues(alpha: 0.65),
              ),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _name,
              autofocus: true,
              enabled: !_busy,
              maxLength: kHolderNameMax,
              textCapitalization: TextCapitalization.words,
              textInputAction: TextInputAction.done,
              onSubmitted: (_) => _submit(),
              decoration: InputDecoration(
                labelText: 'Full name',
                errorText: _error,
                errorMaxLines: 3,
              ),
            ),
            const SizedBox(height: 12),
            FilledButton(
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              onPressed: _busy ? null : _submit,
              child: _busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Text('Save name'),
            ),
          ],
        ),
      ),
    );
  }
}
