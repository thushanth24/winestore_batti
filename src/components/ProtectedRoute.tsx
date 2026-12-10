import { useAuth, UserRole } from '@/hooks/useAuth';
import { Navigate } from 'react-router-dom';

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles?: UserRole[];
}

export function ProtectedRoute({ children, allowedRoles }: ProtectedRouteProps) {
  const { user, profile, loading, profileError, signOut } = useAuth();

  if (loading) {
    if (profileError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-background p-6">
          <div className="w-full max-w-md space-y-4 rounded-xl border bg-card p-6 text-center shadow-sm">
            <h1 className="text-xl font-semibold text-foreground">Unable to load your profile</h1>
            <p className="text-sm text-muted-foreground">{profileError}</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
              <button
                type="button"
                className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
                onClick={() => window.location.reload()}
              >
                Try again
              </button>
              <button
                type="button"
                className="rounded-md border px-4 py-2 text-sm font-medium text-foreground"
                onClick={() => void signOut()}
              >
                Sign out locally
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen flex items-center justify-center bg-background transition-opacity duration-300 ease-in-out">
        <div className="text-center space-y-4">
          <div className="relative inline-block">
            <div className="w-24 h-24 border-4 border-primary/20 rounded-full"></div>
            <div className="absolute top-0 left-0 w-24 h-24 border-4 border-primary border-t-transparent rounded-full animate-spin"></div>
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="w-16 h-16 bg-primary/10 rounded-full animate-pulse"></div>
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-lg font-medium text-foreground">Loading your dashboard</p>
            <p className="text-sm text-muted-foreground">Just a moment please...</p>
          </div>
        </div>
      </div>
    );
  }

  if (!user || !profile) {
    return <Navigate to="/auth" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(profile.role)) {
    const fallback =
      profile.role === 'staff' ? '/pos' : profile.role === 'manager' ? '/dashboard/stock-overview' : '/dashboard';
    return <Navigate to={fallback} replace />;
  }

  return <>{children}</>;
}
