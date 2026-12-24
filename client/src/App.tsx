import { lazy } from 'react';
import type { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { Layout } from './components/Layout';
import { PageSkeleton } from './components/ui';
import { Landing } from './pages/Landing';

// Route-level code splitting: the dashboard views (Recharts on Overview, the
// diff viewer on ReviewDetail) stay out of the landing bundle. Suspense for
// these lives in Layout so the app chrome stays put while a view loads.
const Overview = lazy(() => import('./pages/Overview').then((m) => ({ default: m.Overview })));
const Repos = lazy(() => import('./pages/Repos').then((m) => ({ default: m.Repos })));
const ReviewDetail = lazy(() => import('./pages/ReviewDetail').then((m) => ({ default: m.ReviewDetail })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        <PageSkeleton />
      </div>
    );
  }
  if (!user) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route
        path="/app"
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<Overview />} />
        <Route path="repos" element={<Repos />} />
        <Route path="reviews/:id" element={<ReviewDetail />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
