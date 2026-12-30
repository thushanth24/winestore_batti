import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Lock, Mail } from 'lucide-react';
import { motion } from 'framer-motion';
import { withTimeout } from '@/lib/async';
import { enterAppFullscreen, exitAppFullscreen } from '@/lib/appFullscreen';

const SIGN_IN_TIMEOUT_MS = 12000;

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const { signIn, signOut, user, profile, profileError } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    // Wait for the profile before redirecting. Navigating on `user` alone sent
    // staff to /dashboard, where the route guard saw no profile yet and bounced
    // them to the PIN screen. Picking the landing page by role also skips the
    // pointless /dashboard hop for staff and managers.
    if (!user || !profile) return;
    const landing =
      profile.role === 'staff' ? '/pos' : profile.role === 'manager' ? '/dashboard/stock-overview' : '/dashboard';
    navigate(landing, { replace: true });
  }, [user, profile, navigate]);

  useEffect(() => {
    if (profileError) setLoading(false);
  }, [profileError]);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    enterAppFullscreen();
    setLoading(true);

    let error: { message: string } | null = null;
    try {
      const result = await withTimeout(
        signIn(email, password),
        SIGN_IN_TIMEOUT_MS,
        'Sign-in timed out — check the connection.',
      );
      error = result.error;
    } catch (signInError) {
      error = {
        message: signInError instanceof Error ? signInError.message : 'Sign-in failed.',
      };
    }

    if (error) {
      await exitAppFullscreen();
      toast({
        title: 'Error',
        description: error.message,
        variant: 'destructive',
      });
      setLoading(false);
      return;
    }

    toast({
      title: 'Success',
      description: 'Successfully signed in!',
    });
    // Leave the button in its busy state: the redirect waits on the profile
    // load, and clearing it here makes a still-working sign-in look finished.
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      {/* Brand panel */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.6 }}
        className="relative hidden lg:flex flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-slate-950 via-black to-slate-950 p-12"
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

      {/* Login panel */}
      <div className="flex items-center justify-center bg-white p-6 sm:p-10">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="w-full max-w-md"
        >
          {/* Logo for small screens, where the brand panel is hidden. The dark
              plate is required — the mark's chrome elements disappear on white. */}
          <div className="mx-auto mb-8 flex w-40 items-center justify-center rounded-2xl bg-gradient-to-br from-slate-950 to-black p-4 shadow-lg lg:hidden">
            <img src="/logo.png" alt="TillMate" className="w-full select-none" />
          </div>

          <div className="mb-8">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">Welcome back</h1>
            <p className="mt-2 text-gray-600">Sign in to continue to your dashboard</p>
          </div>

          <form onSubmit={handleSignIn} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="email" className="text-sm font-medium text-gray-700">
                Email Address
              </Label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <Mail className="h-5 w-5 text-blue-500" />
                </div>
                <Input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="pl-10 h-11 rounded-lg border-blue-500 focus:border-blue-500 focus:ring-blue-500"
                  placeholder="Enter your email"
                  required
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password" className="text-sm font-medium text-gray-700">
                  Password
                </Label>
              </div>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <Lock className="h-5 w-5 text-blue-500" />
                </div>
                <Input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pl-10 h-11 rounded-lg border-blue-500 focus:border-blue-500 focus:ring-blue-500"
                  placeholder="Enter your password"
                  required
                />
              </div>
            </div>

            <Button
              type="submit"
              className="w-full h-11 text-base font-medium rounded-lg bg-blue-500 hover:bg-blue-600 text-white"
              disabled={loading}
            >
              {loading ? (
                <>
                  <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  Signing in...
                </>
              ) : 'Sign In'}
            </Button>
          </form>

          {profileError && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              <p>{profileError}</p>
              <button
                type="button"
                className="mt-2 font-medium underline"
                onClick={() => void signOut()}
              >
                Clear this session and start over
              </button>
            </div>
          )}

          <div className="text-center mt-6">
            <Link to="/auth" className="text-sm text-blue-500 hover:text-blue-700 transition-colors">
              Staff? Sign in with PIN instead
            </Link>
          </div>

          <p className="mt-10 text-center text-xs text-gray-400 lg:hidden">
            © {new Date().getFullYear()} axzell innovations. All rights reserved.
          </p>
        </motion.div>
      </div>
    </div>
  );
}
