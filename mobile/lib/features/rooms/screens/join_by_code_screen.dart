import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/error_mapper.dart';
import '../../../data/models/room.dart';
import '../../tournaments/screens/tournament_detail_screen.dart';
import '../../tournaments/tournaments_repository.dart';
import '../rooms_repository.dart';

/// A room's code (6 characters from the rooms' alphabet, without I, L, O,
/// 0 and 1).
final _roomCode = RegExp(r'^[A-HJKMNP-Z2-9]{6}$');

/// Code entry for rooms and hosted tournaments. A private room's owner
/// shares its 6-character code (`/rooms POST` returns it); an organizer
/// shares a tournament's code (6 to 12 letters and digits). A tournament
/// with the code opens to look at before joining; otherwise a room with it
/// is joined straight away.
class JoinByCodeScreen extends ConsumerStatefulWidget {
  const JoinByCodeScreen({super.key});

  @override
  ConsumerState<JoinByCodeScreen> createState() => _JoinByCodeScreenState();
}

class _JoinByCodeScreenState extends ConsumerState<JoinByCodeScreen> {
  final _codeC = TextEditingController();
  bool _joining = false;
  String? _error;

  @override
  void dispose() {
    _codeC.dispose();
    super.dispose();
  }

  Future<void> _join() async {
    final code = _codeC.text.trim().toUpperCase();
    if (code.length < 6 || code.length > 12) {
      setState(() => _error = 'Enter the 6 to 12 characters of the code.');
      return;
    }
    setState(() {
      _joining = true;
      _error = null;
    });
    // A hosted tournament first: its page shows the rules before joining.
    try {
      final preview =
          await ref.read(tournamentsRepositoryProvider).byCode(code);
      if (!mounted) return;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute<void>(
          builder: (_) => TournamentDetailScreen(
            id: preview.summary.id,
            preview: preview,
            code: code,
          ),
        ),
      );
      return;
    } on DioException catch (e) {
      if (e.response?.statusCode != 404) {
        if (mounted) {
          setState(() {
            _error = friendlyError(e);
            _joining = false;
          });
        }
        return;
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = friendlyError(e);
          _joining = false;
        });
      }
      return;
    }
    if (!_roomCode.hasMatch(code)) {
      if (mounted) {
        setState(() {
          _error = 'No tournament or room has that code.';
          _joining = false;
        });
      }
      return;
    }
    try {
      final joined = await ref.read(roomsRepositoryProvider).joinByCode(code);
      if (mounted) Navigator.of(context).pop<RoomSummary>(joined);
    } catch (e) {
      setState(() => _error = friendlyError(e, context: 'room-join'));
    } finally {
      if (mounted) setState(() => _joining = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Join by code',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 24, 20, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Icon(
                Icons.qr_code_2,
                size: 56,
                color: scheme.primary.withValues(alpha: 0.7),
              ),
              const SizedBox(height: 12),
              const Text(
                'Enter a room or tournament code',
                textAlign: TextAlign.center,
                style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
              ),
              const SizedBox(height: 6),
              Text(
                'A room’s 6-character code comes from its owner; a '
                'tournament’s code from its organizer. Capitals or small '
                'letters both work.',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 12,
                  color: scheme.onSurface.withValues(alpha: 0.55),
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 24),
              TextField(
                controller: _codeC,
                autofocus: true,
                textAlign: TextAlign.center,
                textCapitalization: TextCapitalization.characters,
                maxLength: 12,
                inputFormatters: [
                  // Letters and digits: room codes skip lookalikes (I, L, O,
                  // 0, 1), but an organizer may pick any tournament code.
                  FilteringTextInputFormatter.allow(RegExp(r'[A-Za-z0-9]')),
                  _UppercaseFormatter(),
                ],
                style: const TextStyle(
                  fontSize: 26,
                  fontWeight: FontWeight.w900,
                  letterSpacing: 6,
                ),
                decoration: const InputDecoration(
                  counterText: '',
                  hintText: 'ABCDEF',
                ),
                onSubmitted: (_) => _join(),
              ),
              if (_error != null) ...[
                const SizedBox(height: 12),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  decoration: BoxDecoration(
                    color: Colors.redAccent.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Text(
                    _error!,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                      color: Colors.redAccent,
                      fontSize: 12.5,
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 24),
              FilledButton(
                onPressed: _joining ? null : _join,
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
                child: _joining
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text(
                        'Continue',
                        style: TextStyle(fontWeight: FontWeight.w800),
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _UppercaseFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) =>
      newValue.copyWith(text: newValue.text.toUpperCase());
}
