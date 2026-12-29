import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AuthStatusResponse } from '@readbook/shared';
import { Loader2 } from 'lucide-react';
import { ApiError, registerUnauthorizedHandler } from './lib/api';
import { ttsPlayer } from './lib/tts';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { AppLayout } from './components/AppLayout';

const LibraryPage = lazy(() =>
  import('./pages/LibraryPage').then((m) => ({ default: m.LibraryPage }))
);
const ReaderPage = lazy(() =>
  import('./pages/ReaderPage').then((m) => ({ default: m.ReaderPage }))
);
const TrainingPage = lazy(() =>
  import('./pages/TrainingPage').then((m) => ({ default: m.TrainingPage }))
);
const StudioPage = lazy(() =>
  import('./pages/StudioPage').then((m) => ({ default: m.StudioPage }))
);
const PhrasebookPage = lazy(() =>
  import('./pages/PhrasebookPage').then((m) => ({ default: m.PhrasebookPage }))
);
const BackupsPage = lazy(() =>
  import('./pages/BackupsPage').then((m) => ({ default: m.BackupsPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403 || error.status === 404)) {
          return false;
        }
        return failureCount < 2;
      }
    }
  }
});

registerUnauthorizedHandler(() => {
  ttsPlayer.stop();
  queryClient.setQueryData<AuthStatusResponse | undefined>(['auth-status'], (prev) =>
    prev ? { ...prev, authenticated: false } : undefined
  );
  void queryClient.invalidateQueries({ queryKey: ['auth-status'] });
});

function PageFallback() {
  return (
    <div className="min-h-[40vh] flex items-center justify-center gap-2 text-sm text-secondary">
      <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--accent-primary)' }} />
      <span>正在加载页面...</span>
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthGate>
            <Suspense fallback={<PageFallback />}>
              <Routes>
                {/* Distraction-free immersive Reader routes */}
                <Route path="/read/:bookId" element={<ReaderPage />} />
                <Route path="/read/:bookId/:chapterIndex" element={<ReaderPage />} />

                {/* Main App Shell */}
                <Route element={<AppLayout />}>
                  <Route path="/" element={<LibraryPage />} />
                  <Route path="/training" element={<TrainingPage />} />
                  <Route path="/studio" element={<StudioPage />} />
                  <Route path="/phrasebook" element={<PhrasebookPage />} />
                  <Route path="/backups" element={<BackupsPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
              </Routes>
            </Suspense>
          </AuthGate>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
