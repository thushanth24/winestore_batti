import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AuthError, User, Session } from '@supabase/supabase-js';
import { supabase, SUPABASE_AUTH_STORAGE_KEY } from '@/integrations/supabase/client';
import { withTimeout } from '@/lib/async';
import { exitAppFullscreen } from '@/lib/appFullscreen';

export type UserRole = 'super_admin' | 'admin' | 'manager' | 'staff';

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  pin_enabled?: boolean;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: UserProfile | null;
  loading: boolean;
  /**
   * Why the profile could not be loaded, phrased for a cashier to read off the
   * screen. Retries continue in the background while this is set.
   */
  profileError: string | null;
  signIn: (email: string, password: string) => Promise<{ error: AuthError | null }>;
  signUp: (email: string, password: string, fullName: string) => Promise<{ error: AuthError | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Backoff for a failed profile fetch, capped at the last value and repeated
// for as long as the session lives.
const PROFILE_RETRY_DELAYS_MS = [1000, 3000, 8000, 20000, 30000];
const PROFILE_REQUEST_TIMEOUT_MS = 10000;
const AUTH_INITIALIZATION_TIMEOUT_MS = 15000;
const SIGN_OUT_TIMEOUT_MS = 5000;

// Beyond this the terminal's clock is far enough out that Postgres will reject
// its tokens. Well above any plausible network delay.
const MAX_CLOCK_SKEW_SECONDS = 60;
const CACHED_PROFILE_KEY = 'winestore-pos:last-profile';
const PROFILE_CACHE_MAX_AGE_MS = 8 * 60 * 60 * 1000;

interface CachedProfile {
  cachedAt: number;
  profile: UserProfile;
}

function readCachedProfile(userId: string): UserProfile | null {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHED_PROFILE_KEY) || 'null') as CachedProfile | null;
    if (!cached?.profile || cached.profile.id !== userId || !cached.profile.is_active) return null;
    if (!Number.isFinite(cached.cachedAt) || Date.now() - cached.cachedAt > PROFILE_CACHE_MAX_AGE_MS) {
      localStorage.removeItem(CACHED_PROFILE_KEY);
      return null;
    }
    return cached.profile;
  } catch {
    localStorage.removeItem(CACHED_PROFILE_KEY);
    return null;
  }
}

function cacheProfile(profile: UserProfile) {
  const cached: CachedProfile = { cachedAt: Date.now(), profile };
  localStorage.setItem(CACHED_PROFILE_KEY, JSON.stringify(cached));
}

function clearPersistedSession() {
  localStorage.removeItem(CACHED_PROFILE_KEY);
  localStorage.removeItem(SUPABASE_AUTH_STORAGE_KEY);
  localStorage.removeItem(`${SUPABASE_AUTH_STORAGE_KEY}-code-verifier`);
}

/**
 * Seconds the terminal's clock runs ahead of the server's, read from the JWT's
 * `iat`. Sign-in itself does not care about the local clock, but every
 * authenticated request afterwards does — which is why a skewed terminal signs
 * in happily and then fails on the very first data fetch.
 */
function clockSkewSeconds(accessToken: string | undefined): number | null {
  if (!accessToken) return null;
  try {
    const payload = accessToken.split('.')[1];
    if (!payload) return null;
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof decoded.iat !== 'number') return null;
    return Math.round(Date.now() / 1000 - decoded.iat);
  } catch {
    return null;
  }
}

function describeProfileFailure(error: { message?: string } | null, skew: number | null): string {
  const detail = error?.message || 'unknown error';
  if (skew !== null && Math.abs(skew) > MAX_CLOCK_SKEW_SECONDS) {
    const direction = skew > 0 ? 'ahead of' : 'behind';
    const minutes = Math.round(Math.abs(skew) / 60);
    return `This terminal's clock is ~${minutes} min ${direction} the server. Fix its date and time. (${detail})`;
  }
  return detail;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);
  // Mirrors `profile` so the auth callback, which closes over the first
  // render's state, can read the current value.
  const profileRef = useRef<UserProfile | null>(null);
  const clockSkewRef = useRef<number | null>(null);
  const authGenerationRef = useRef(0);
  const signOutInProgressRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    let disposed = false;
    // Bumped whenever the signed-in user changes, so a retry still in flight
    // for a previous session can't overwrite the current profile.
    let receivedInitialSession = false;
    const retryTimers = new Set<ReturnType<typeof setTimeout>>();

    const applyProfile = (next: UserProfile | null) => {
      profileRef.current = next;
      setProfile(next);
    };

    const loadProfile = async (userId: string, forGeneration: number, attempt = 0) => {
      const controller = new AbortController();
      let result: { data: unknown; error: { message?: string } | null };
      try {
        result = await withTimeout(
          supabase
            .from('profiles')
            .select('*')
            .eq('id', userId)
            .abortSignal(controller.signal)
            .maybeSingle(),
          PROFILE_REQUEST_TIMEOUT_MS,
          'Profile request timed out — check the connection.',
        );
      } catch (requestError) {
        controller.abort();
        result = {
          data: null,
          error: { message: requestError instanceof Error ? requestError.message : 'Profile request failed.' },
        };
      }

      const { data, error } = result;

      if (disposed || forGeneration !== authGenerationRef.current) return;

      if (error) {
        // A failed request proves nothing about the session — on a shop
        // terminal it is almost always a WiFi blip or a wake-from-sleep race.
        // Signing out here is what drops the cashier back to the PIN pad
        // mid-shift. Keep any profile we already have and retry instead.
        //
        // A genuinely invalid session resolves itself: supabase-js fails to
        // refresh the token and emits SIGNED_OUT, which bumps the generation
        // and stops these retries.
        console.error('Error fetching profile, retrying:', error);
        setProfileError(describeProfileFailure(error, clockSkewRef.current));
        const delay = PROFILE_RETRY_DELAYS_MS[Math.min(attempt, PROFILE_RETRY_DELAYS_MS.length - 1)];
        const retryTimer = setTimeout(() => {
          retryTimers.delete(retryTimer);
          loadProfile(userId, forGeneration, attempt + 1);
        }, delay);
        retryTimers.add(retryTimer);
        // `loading` is deliberately left alone: on a cold start it keeps the
        // route guard on its spinner rather than bouncing to the PIN pad.
        return;
      }

      if (!data) {
        // Valid token, no profile row — an orphaned session, or one whose
        // profile RLS policy hides it. Sign out or the app ping-pongs between
        // the login screen and the protected routes.
        void exitAppFullscreen();
        setProfileError('Signed in, but this account has no profile record.');
        authGenerationRef.current += 1;
        clearPersistedSession();
        setSession(null);
        setUser(null);
        applyProfile(null);
        setLoading(false);
        return;
      }

      const loadedProfile = data as UserProfile;
      if (!loadedProfile.is_active) {
        void exitAppFullscreen();
        setProfileError('This staff account has been deactivated. Ask an administrator to reactivate it.');
        authGenerationRef.current += 1;
        clearPersistedSession();
        setSession(null);
        setUser(null);
        applyProfile(null);
        setLoading(false);
        return;
      }

      setProfileError(null);
      applyProfile(loadedProfile);
      cacheProfile(loadedProfile);
      setLoading(false);
    };

    const applySession = (nextSession: Session | null, event?: string) => {
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      clockSkewRef.current = clockSkewSeconds(nextSession?.access_token);
      receivedInitialSession = true;

      if (!nextSession?.user) {
        authGenerationRef.current += 1;
        applyProfile(null);
        if (event === 'SIGNED_OUT') {
          void exitAppFullscreen();
          clearPersistedSession();
          setProfileError(null);
        }
        setLoading(false);
        return;
      }

      // A token refresh does not change who is signed in. Refetching the
      // profile would hand a routine background event — one that fires on
      // every wake from sleep — the power to fail.
      if (event === 'TOKEN_REFRESHED' && profileRef.current?.id === nextSession.user.id) {
        return;
      }

      const forGeneration = ++authGenerationRef.current;

      // A session that just appeared has no profile yet. Without flagging
      // loading here, route guards see "signed in but no profile" for the
      // window before the fetch resolves and treat it as not signed in —
      // bouncing a successful login straight back to the PIN screen.
      if (profileRef.current?.id !== nextSession.user.id) {
        const cachedProfile = readCachedProfile(nextSession.user.id);
        applyProfile(cachedProfile);
        // A previously loaded profile lets an already signed-in shop terminal
        // open the POS during an outage. It is refreshed as soon as the server
        // can be reached.
        setLoading(!cachedProfile);
      }

      // Defer to avoid running Supabase calls inside the auth callback.
      setTimeout(() => loadProfile(nextSession.user.id, forGeneration), 0);
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, nextSession) => applySession(nextSession, event)
    );

    // onAuthStateChange emits INITIAL_SESSION. A separate getSession call races
    // that event and used to start duplicate/stale profile requests.
    const initializationTimer = setTimeout(() => {
      if (!receivedInitialSession && !disposed) {
        setProfileError('Session initialization timed out — check the connection and reload the app.');
      }
    }, AUTH_INITIALIZATION_TIMEOUT_MS);

    return () => {
      disposed = true;
      clearTimeout(initializationTimer);
      retryTimers.forEach(clearTimeout);
      retryTimers.clear();
      subscription.unsubscribe();
    };
  }, []);

  const signIn = async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    if (!error && data.user) {
      const profileResult = await supabase.from('profiles').select('role,is_active').eq('id', data.user.id).single();
      if (!profileResult.error && (profileResult.data.role === 'staff' || !profileResult.data.is_active)) {
        await supabase.auth.signOut({ scope: 'local' });
        return { error: new AuthError(profileResult.data.role === 'staff'
          ? 'Salesmen / Cashiers must use PIN sign-in.'
          : 'This account is inactive.', 403) };
      }
    }
    return { error };
  };

  const signUp = async (email: string, password: string, fullName: string) => {
    const redirectUrl = `${window.location.origin}/`;
    
    const { error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectUrl,
        data: {
          full_name: fullName,
        },
      },
    });
    return { error };
  };

  const signOut = (): Promise<void> => {
    if (signOutInProgressRef.current) return signOutInProgressRef.current;

    void exitAppFullscreen();
    const work = (async () => {
      const accessToken = session?.access_token;

      // Clear the terminal first. Revoking the refresh token is best-effort and
      // must never keep a cashier trapped in the signed-in UI.
      authGenerationRef.current += 1;
      clearPersistedSession();
      profileRef.current = null;
      setSession(null);
      setUser(null);
      setProfile(null);
      setProfileError(null);
      setLoading(false);

      if (navigator.onLine && accessToken) {
        try {
          const { error } = await withTimeout(
            supabase.auth.admin.signOut(accessToken, 'local'),
            SIGN_OUT_TIMEOUT_MS,
            'Sign-out request timed out.',
          );
          if (error) console.warn('Local sign-out succeeded but server revocation failed:', error);
        } catch (error) {
          console.warn('Local sign-out succeeded but server revocation failed:', error);
        }
      }
    })();

    signOutInProgressRef.current = work;
    return work.finally(() => {
      if (signOutInProgressRef.current === work) signOutInProgressRef.current = null;
    });
  };

  const value = {
    user,
    session,
    profile,
    loading,
    profileError,
    signIn,
    signUp,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
