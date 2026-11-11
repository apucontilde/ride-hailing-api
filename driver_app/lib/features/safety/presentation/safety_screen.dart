import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import '../../../core/location/location_service.dart';
import '../data/safety_repository.dart';

/// US-12 safety/support surface: an acknowledgement-only SOS and a feedback
/// dialog.
///
/// The UI says plainly that SOS only reaches the support team and does **not**
/// dispatch emergency services: the backend handler is ack-only
/// (`internal/handler/platform.go:52-68`), and an unqualified "SOS" button
/// would invite a driver in danger to rely on it.
///
/// It is a [ConsumerStatefulWidget] because both actions are one-shot network
/// calls: each needs its own in-flight guard (a double tap used to fire two
/// alerts) and a confirmation step for SOS, which is not undoable.
class SafetyScreen extends ConsumerStatefulWidget {
  const SafetyScreen({super.key});

  @override
  ConsumerState<SafetyScreen> createState() => _SafetyScreenState();
}

class _SafetyScreenState extends ConsumerState<SafetyScreen> {
  bool _sendingSos = false;
  bool _sendingFeedback = false;

  Future<void> _confirmAndSendSos() async {
    if (_sendingSos) return;
    // An SOS cannot be taken back, and the button sits in a list of ordinary
    // actions — so it asks once, naming what it will do.
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        key: const Key('sos-confirm-dialog'),
        title: const Text('Send an SOS alert?'),
        content: const Text(
          'Our support team is alerted with your last known position. '
          'This does not contact emergency services — call your local '
          'emergency number if you are in danger.',
        ),
        actions: [
          TextButton(
            key: const Key('sos-cancel'),
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('sos-confirm'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Send SOS'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    await _sendSos();
  }

  Future<void> _sendSos() async {
    if (_sendingSos) return;
    final position = ref.read(lastPositionProvider);
    if (position == null) {
      _show('Location unavailable — cannot send SOS.');
      return;
    }
    setState(() => _sendingSos = true);
    try {
      await ref.read(safetyRepositoryProvider).sendSos(
            lat: position.lat,
            lng: position.lng,
          );
      if (!mounted) return;
      _show('SOS sent — our support team has been alerted.');
    } catch (_) {
      if (!mounted) return;
      _show('Could not send SOS. Please call emergency services.');
    } finally {
      if (mounted) setState(() => _sendingSos = false);
    }
  }

  Future<void> _openFeedback() async {
    if (_sendingFeedback) return;
    // No `TextEditingController`: the dialog outlives `showDialog` during its
    // exit animation, so disposing one here would assert mid-frame.
    var message = '';
    final submitted = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Send feedback'),
        content: TextField(
          key: const Key('feedback-input'),
          autofocus: true,
          minLines: 1,
          maxLines: 4,
          onChanged: (value) => message = value,
          decoration: const InputDecoration(
            labelText: 'What went wrong?',
            hintText: 'Describe the issue',
            border: OutlineInputBorder(),
          ),
        ),
        actions: [
          TextButton(
            key: const Key('feedback-cancel'),
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: const Text('Cancel'),
          ),
          FilledButton(
            key: const Key('feedback-send'),
            onPressed: () => Navigator.of(dialogContext).pop(message.trim()),
            child: const Text('Send'),
          ),
        ],
      ),
    );
    if (submitted == null || submitted.isEmpty) return;
    if (!mounted) return;
    await _sendFeedback(submitted);
  }

  Future<void> _sendFeedback(String message) async {
    if (_sendingFeedback) return;
    setState(() => _sendingFeedback = true);
    try {
      await ref.read(safetyRepositoryProvider).sendFeedback(
            type: 'app_issue',
            message: message,
          );
      if (!mounted) return;
      _show('Thanks — feedback sent.');
    } catch (_) {
      if (!mounted) return;
      _show('Could not send feedback. Please try again.');
    } finally {
      if (mounted) setState(() => _sendingFeedback = false);
    }
  }

  void _show(String message) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message)),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Safety & support'),
        // Pushed from Settings, but an explicit fallback keeps the arrow
        // guaranteed even if `/safety` is deep-linked (where a pop is a no-op).
        leading: AppBackButton(onFallback: () => context.go('/settings')),
      ),
      body: ListView(
        padding: const EdgeInsets.all(24),
        children: [
          const Icon(Icons.health_and_safety_outlined, size: 64),
          const SizedBox(height: 16),
          Text(
            'Emergency SOS',
            textAlign: TextAlign.center,
            style: AppTextStyles.title,
          ),
          const SizedBox(height: 8),
          const Text(
            'Sends an alert with your last known position to our support team. '
            'This does not contact emergency services — if you are in danger, '
            'call your local emergency number.',
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 16),
          AppButton(
            key: const Key('sos-button'),
            label: 'Send SOS',
            variant: AppButtonVariant.danger,
            icon: Icons.sos_outlined,
            isLoading: _sendingSos,
            onPressed: _confirmAndSendSos,
          ),
          const SizedBox(height: 32),
          Text(
            'Feedback',
            textAlign: TextAlign.center,
            style: AppTextStyles.title,
          ),
          const SizedBox(height: 8),
          const Text(
            'Tell us about a problem with the app.',
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 16),
          AppButton(
            key: const Key('feedback-button'),
            label: 'Send feedback',
            variant: AppButtonVariant.secondary,
            icon: Icons.feedback_outlined,
            isLoading: _sendingFeedback,
            onPressed: _openFeedback,
          ),
        ],
      ),
    );
  }
}
