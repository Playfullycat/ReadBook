import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PreprocessJobSummary, PreprocessSseEvent } from '@readbook/shared';
import { api } from '../lib/api';

export function usePreprocessEvents(enabled = true) {
  const queryClient = useQueryClient();
  const receivedInitialSnapshotRef = useRef(false);

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    receivedInitialSnapshotRef.current = false;

    const es = new EventSource('/api/preprocess/events', { withCredentials: true });

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as PreprocessSseEvent;

        if (data.type === 'snapshot' && data.jobs) {
          queryClient.setQueryData<{ jobs: PreprocessJobSummary[] }>(['preprocess-jobs'], {
            jobs: data.jobs
          });
          if (receivedInitialSnapshotRef.current) {
            queryClient.invalidateQueries({ queryKey: ['books'] });
            queryClient.invalidateQueries({ queryKey: ['book'] });
            queryClient.invalidateQueries({ queryKey: ['chapter'] });
          }
          receivedInitialSnapshotRef.current = true;
          return;
        }

        if (data.type === 'job_updated' && data.job) {
          const updatedJob = data.job;
          queryClient.setQueryData<{ jobs: PreprocessJobSummary[] }>(
            ['preprocess-jobs'],
            (prev) => {
              const existing = prev?.jobs ?? [];
              const idx = existing.findIndex((j) => j.id === updatedJob.id);
              if (idx >= 0) {
                const next = [...existing];
                next[idx] = updatedJob;
                return { jobs: next };
              }
              return { jobs: [updatedJob, ...existing] };
            }
          );

          if (updatedJob.status === 'done' || updatedJob.status === 'failed') {
            queryClient.invalidateQueries({ queryKey: ['books'] });
            queryClient.invalidateQueries({ queryKey: ['book', updatedJob.bookId] });
          }
          return;
        }

        if (data.type === 'chapter_updated' && data.bookId !== undefined) {
          queryClient.invalidateQueries({ queryKey: ['books'] });
          queryClient.invalidateQueries({ queryKey: ['book', data.bookId] });
          if (data.chapterIndex !== undefined) {
            queryClient.invalidateQueries({
              queryKey: ['chapter', data.bookId, data.chapterIndex]
            });
          }
        }
      } catch {}
    };

    es.onerror = () => {
      void api.getAuthStatus().then((status) => {
        if (status.passwordEnabled && !status.authenticated) {
          es.close();
          queryClient.setQueryData(['auth-status'], status);
        }
      }).catch(() => undefined);
    };

    return () => {
      es.close();
    };
  }, [enabled, queryClient]);
}
