import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import '../../../core/auth/auth_provider.dart';
import '../../../core/platform/enter_to_submit.dart';
import '../../../core/router/post_auth_route.dart';
import '../../home/data/current_ride_provider.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;
  bool _rememberMe = false;
  bool _isSubmitting = false;

  @override
  void initState() {
    super.initState();
    _loadRememberedEmail();
  }

  Future<void> _loadRememberedEmail() async {
    final email = await ref.read(authProvider.notifier).getRememberedEmail();
    if (email != null) {
      setState(() {
        _emailController.text = email;
        _rememberMe = true;
      });
    }
  }

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_isSubmitting || ref.read(authProvider).isLoading) return;
    if (!_formKey.currentState!.validate()) return;

    _isSubmitting = true;
    try {
      final email = _emailController.text.trim();
      final password = _passwordController.text;
      final notifier = ref.read(authProvider.notifier);

      if (notifier.needsAccountSwitch(email)) {
        final currentEmail =
            ref.read(authProvider).user?.email ?? 'your account';
        final confirmed = await showDialog<bool>(
          context: context,
          builder: (dialogContext) => AlertDialog(
            title: const Text('Switch account?'),
            content: Text('Sign out of $currentEmail and sign in as $email?'),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(dialogContext).pop(false),
                child: const Text('Cancel'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(dialogContext).pop(true),
                child: const Text('Switch account'),
              ),
            ],
          ),
        );
        if (confirmed != true) return;
        await notifier.switchAccount(email, password);
      } else {
        await notifier.login(email, password);
      }

      if (_rememberMe) {
        await ref.read(authProvider.notifier).setRememberedEmail(email);
      } else {
        await ref.read(authProvider.notifier).setRememberedEmail(null);
      }

      if (!mounted) return;
      final authState = ref.read(authProvider);
      if (authState.isAuthenticated) {
        // A fresh login can happen while an earlier ride is still active (e.g.
        // the app was reloaded and the rider signed back in). Restore the ride
        // before choosing the route — `resolvePostAuthRoute` sends a matched
        // ride to the matching screen, an accepted one to the active trip, and
        // an empty session home.
        await ref.read(currentRideProvider.notifier).checkOnce();
        if (!mounted) return;
        context.go(
          resolvePostAuthRoute(authState, ref.read(currentRideProvider)),
        );
      }
    } finally {
      _isSubmitting = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final authState = ref.watch(authProvider);
    final enterSubmits = shouldSubmitOnEnter(
      isWeb: kIsWeb,
      platform: defaultTargetPlatform,
    );

    return Scaffold(
      appBar: AppBar(title: const Text('Log In')),
      // Scrollable + centred: the form used to be a bare centred `Column`, so
      // the keyboard (or a 320 dp-tall screen) turned it into render overflow
      // stripes. `Center` keeps the short-screen look; the scroll view takes
      // over exactly when the viewport shrinks.
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(AppSpacing.xl),
            child: AutofillGroup(
              child: Form(
                key: _formKey,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    AppTextField(
                      controller: _emailController,
                      label: 'Email',
                      hint: 'Enter your email',
                      keyboardType: TextInputType.emailAddress,
                      autofillHints: const [
                        AutofillHints.email,
                        AutofillHints.username,
                      ],
                      prefixIcon: const Icon(Icons.email_outlined),
                      validator: Validators.validateEmail,
                      textInputAction:
                          enterSubmits ? TextInputAction.next : null,
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    AppTextField(
                      controller: _passwordController,
                      label: 'Password',
                      hint: 'Enter your password',
                      obscureText: _obscurePassword,
                      autofillHints: const [AutofillHints.password],
                      prefixIcon: const Icon(Icons.lock_outlined),
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscurePassword
                              ? Icons.visibility_off
                              : Icons.visibility,
                        ),
                        onPressed: () => setState(
                          () => _obscurePassword = !_obscurePassword,
                        ),
                      ),
                      validator: (value) =>
                          Validators.validateRequired(value, 'Password'),
                      textInputAction:
                          enterSubmits ? TextInputAction.done : null,
                      onFieldSubmitted:
                          enterSubmits ? (_) => _submit() : null,
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    Row(
                      children: [
                        Checkbox(
                          value: _rememberMe,
                          onChanged: (value) =>
                              setState(() => _rememberMe = value ?? false),
                        ),
                        // The label is part of the control it names.
                        Expanded(
                          child: InkWell(
                            onTap: () =>
                                setState(() => _rememberMe = !_rememberMe),
                            child: const Padding(
                              padding: EdgeInsets.symmetric(
                                vertical: AppSpacing.md,
                              ),
                              child: Text('Remember me'),
                            ),
                          ),
                        ),
                      ],
                    ),
                    if (authState.error != null) ...[
                      const SizedBox(height: AppSpacing.md),
                      Text(
                        authState.error!,
                        style: AppTextStyles.body.copyWith(
                          color: AppColors.danger,
                        ),
                      ),
                    ],
                    const SizedBox(height: AppSpacing.xl),
                    AppButton(
                      label: 'Log In',
                      onPressed: _submit,
                      isLoading: authState.isLoading,
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    TextButton(
                      onPressed: () => context.go('/forgot-password'),
                      child: const Text('Forgot password?'),
                    ),
                    TextButton(
                      onPressed: () => context.go('/register'),
                      child: const Text("Don't have an account? Sign up"),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
