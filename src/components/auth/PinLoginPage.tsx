import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import '@/types/supabase_rpc';
import { Button } from '@/components/ui/button';
import { Delete } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { withTimeout } from '@/lib/async';
import { getDeviceId } from '@/lib/deviceMonitoring';
import { PIN_MAX_LENGTH, isValidPin } from '@/lib/pinPolicy';

const REQUEST_TIMEOUT_MS = 12000;
const PROFILE_WAIT_MS = 15000;

// Every network stage is bounded so flaky WiFi cannot freeze the keypad.
export default function PinLoginPage() {
  const { user, profile, signOut, profileError } = useAuth();
  const navigate = useNavigate();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const requestInProgress = useRef(false);
  // Sign-in succeeded; waiting on useAuth to load the profile before the
  // redirect effect can pick a landing page.
  const [awaitingProfile, setAwaitingProfile] = useState(false);
  const [profileStalled, setProfileStalled] = useState(false);

  useEffect(() => {
    // Wait for the profile so we land staff/managers on the right page and
    // avoid an extra redirect hop through /dashboard.
    if (!user || !profile) return;
    const landing =
      profile.role === 'staff' ? '/pos' : profile.role === 'manager' ? '/dashboard/stock-overview' : '/dashboard';
    navigate(landing, { replace: true });
  }, [user, profile, navigate]);

  // useAuth retries a failed profile fetch indefinitely rather than signing the
  // user out, which is right for a cashier mid-shift but means a signed-in user
  // can sit here with no profile and no feedback. Give that a visible end.
  useEffect(() => {
    if (!awaitingProfile || profile) return;
    const timer = setTimeout(() => setProfileStalled(true), PROFILE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [awaitingProfile, profile]);

  useEffect(() => {
    if (awaitingProfile && profileError) setProfileStalled(true);
  }, [awaitingProfile, profileError]);

  const isLocked = false;

  // Two very different failures used to collapse into "Incorrect PIN": the PIN
  // not matching anyone, and the terminal being unable to sign in at all. The
  // second one makes a broken terminal look like a staff mistake — every PIN
  // appears wrong — so it now reports what actually happened and does not burn
  // a lockout attempt.
  const attemptLogin = useCallback(async (enteredPin: string) => {
    if (!isValidPin(enteredPin) || requestInProgress.current) return;
    requestInProgress.current = true;
    setSubmitting(true);
    setError(null);

    type Failure = { wrongPin: boolean; message: string };

    const failure: Failure | null = await (async (): Promise<Failure | null> => {
      const { data, error: pinLoginError } = await withTimeout(
        supabase.functions.invoke('pin-login', { body: { pin: enteredPin, terminal_id: getDeviceId() } }),
        REQUEST_TIMEOUT_MS,
        'PIN check timed out — check the connection.',
      );

      if (pinLoginError) {
        let serverCode: string | undefined;
        let serverMessage: string | undefined;
        const context = 'context' in pinLoginError ? pinLoginError.context : null;
        if (context instanceof Response) {
          try {
            const body = await context.clone().json() as { code?: string; error?: string };
            serverCode = body.code;
            serverMessage = body.error;
          } catch {
            // Preserve the SDK error when the response was not JSON.
          }
        }
        return {
          wrongPin: serverCode === 'INVALID_PIN',
          message: serverMessage || `Cannot reach sign-in service — ${pinLoginError.message}`,
        };
      }

      if (!data?.access_token || !data?.refresh_token) {
        return { wrongPin: false, message: 'Sign-in service returned an incomplete session.' };
      }

      const { error: sessionError } = await withTimeout(
        supabase.auth.setSession({
          access_token: data.access_token,
          refresh_token: data.refresh_token,
        }),
        REQUEST_TIMEOUT_MS,
        'Saving the session timed out — reload the app.',
      );
      if (sessionError) {
        return { wrongPin: false, message: `Could not save the session — ${sessionError.message}` };
      }

      return null;
    })().catch((err: unknown) => ({
      wrongPin: false,
      message: err instanceof Error ? err.message : 'Sign-in failed — unknown error',
    }));

    if (!failure) {
      // Deliberately leave `submitting` set: the pad stays disabled and shows
      // progress until the redirect effect unmounts this page.
      setAwaitingProfile(true);
      return;
    }

    requestInProgress.current = false;
    setSubmitting(false);
    setPin('');

    if (!failure.wrongPin) {
      setError(failure.message);
      return;
    }

    setError(failure.message);
  }, []);

  const handleDigit = (digit: string) => {
    if (isLocked || submitting || pin.length >= PIN_MAX_LENGTH) return;
    setError(null);
    const next = pin + digit;
    setPin(next);
    if (next.length === PIN_MAX_LENGTH) void attemptLogin(next);
  };

  const handleBackspace = () => {
    if (isLocked || submitting) return;
    setError(null);
    setPin((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    if (isLocked || submitting) return;
    setError(null);
    setPin('');
  };

  // Escape hatch for a stalled sign-in, so a terminal that got stuck between
  // authenticated and profile-loaded isn't bricked until someone reboots it.
  const handleStartOver = async () => {
    setProfileStalled(false);
    setAwaitingProfile(false);
    requestInProgress.current = false;
    setSubmitting(false);
    setPin('');
    setError(null);
    await signOut();
  };

  const statusMessage = profileStalled
    ? profileError
      ? `Signed in, but your profile did not load. ${profileError}`
      : 'Signed in, but your profile did not load. Check the connection.'
    : awaitingProfile
      ? 'Signing you in...'
      : submitting
        ? 'Checking PIN...'
        : profileError;

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-slate-900">
      {/* Brand panel */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.6 }}
        className="relative hidden lg:flex flex-col items-center justify-center overflow-hidden border-r border-white/10 bg-gradient-to-br from-slate-950 via-black to-slate-950 p-12"
      >
        {/* Neutral glow lifts the mark off the black without tinting it */}
        <div className="pointer-events-none absolute h-[34rem] w-[34rem] rounded-full bg-white/[0.07] blur-3xl" />

        <motion.img
          src="/logo.png"
          alt="TillMate"
          initial={{ opacity: 0, scale: 0.94 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.6, delay: 0.1 }}
          className="relative w-full max-w-md select-none"
        />

        <p className="relative mt-2 max-w-sm text-center text-base text-slate-400">
          Smart inventory &amp; point of sale for modern teams
        </p>

        <p className="absolute bottom-8 text-xs text-slate-600">
          © {new Date().getFullYear()} axzell innovations. All rights reserved.
        </p>
      </motion.div>

      {/* PIN panel */}
      <div className="flex items-center justify-center p-4 sm:p-10">
        <div className="w-full max-w-xs">
          <div className="flex flex-col items-center mb-8">
            {/* Logo for small screens, where the brand panel is hidden */}
            <img
              src="/logo.png"
              alt="TillMate"
              className="mb-4 w-32 select-none lg:hidden"
            />
            <h1 className="text-2xl font-bold text-white">PIN Sign In</h1>
            <p className="text-sm text-slate-400 mt-1">Enter your PIN. For four digits, tap Sign In.</p>
          </div>

          <motion.div
            animate={error && !isLocked ? { x: [0, -8, 8, -8, 8, 0] } : {}}
            transition={{ duration: 0.35 }}
            className={`flex justify-center gap-3 mb-6 ${submitting ? 'animate-pulse' : ''}`}
          >
            {Array.from({ length: PIN_MAX_LENGTH }).map((_, i) => (
              <div
                key={i}
                className={`h-4 w-4 rounded-full border-2 transition-colors ${
                  i < pin.length ? 'bg-emerald-400 border-emerald-400' : 'border-slate-600'
                }`}
              />
            ))}
          </motion.div>

          {/* min-h rather than h: a server/terminal error is a full sentence
              and must not be clipped — it is the only diagnosis a cashier can
              read out over the phone. */}
          <div className="min-h-6 text-center mb-4">
            <AnimatePresence mode="wait">
              {(statusMessage || error) && (
                <motion.p
                  key={statusMessage || error}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className={`text-sm break-words ${
                    profileStalled ? 'text-red-400' : statusMessage ? 'text-slate-400' : 'text-red-400'
                  }`}
                >
                  {statusMessage ||
                    error}
                </motion.p>
              )}
            </AnimatePresence>
          </div>

          {profileStalled && (
            <Button
              type="button"
              variant="outline"
              className="mb-4 h-12 w-full border-slate-600 bg-transparent text-base font-semibold text-slate-200 hover:bg-slate-800 hover:text-white"
              onClick={handleStartOver}
            >
              Start Over
            </Button>
          )}

          <div className="grid grid-cols-3 gap-3">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                onClick={() => handleDigit(digit)}
                disabled={isLocked || submitting}
                className="h-16 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 active:scale-95 text-white text-2xl font-semibold transition-all disabled:opacity-40 disabled:active:scale-100"
              >
                {digit}
              </button>
            ))}
            <button
              onClick={handleClear}
              disabled={isLocked || submitting}
              className="h-16 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 active:scale-95 text-slate-300 text-sm font-medium transition-all disabled:opacity-40"
            >
              Clear
            </button>
            <button
              onClick={() => handleDigit('0')}
              disabled={isLocked || submitting}
              className="h-16 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 active:scale-95 text-white text-2xl font-semibold transition-all disabled:opacity-40 disabled:active:scale-100"
            >
              0
            </button>
            <button
              onClick={handleBackspace}
              disabled={isLocked || submitting}
              className="h-16 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-600 active:scale-95 text-slate-300 flex items-center justify-center transition-all disabled:opacity-40"
            >
              <Delete className="h-5 w-5" />
            </button>
          </div>

          <Button type="button" className="mt-4 h-12 w-full" disabled={isLocked || submitting || !isValidPin(pin)} onClick={() => void attemptLogin(pin)}>
            Sign In
          </Button>

          <div className="text-center mt-8">
            <Link to="/login" className="text-sm text-slate-500 hover:text-slate-300 transition-colors">
              Sign in with email instead
            </Link>
          </div>

          <p className="mt-10 text-center text-xs text-slate-600 lg:hidden">
            © {new Date().getFullYear()} axzell innovations. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  );
}
