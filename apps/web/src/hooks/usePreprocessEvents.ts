import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PreprocessJobSummary, PreprocessSseEvent } from '@readbook/shared';

/**
 * Subscribes to /api/preprocess/events over SSE and keeps TanStack Query caches
 * (jobs, books, active chapter) synchronized in real time.
 */
export function usePreprocessEvents(enabled = true) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;

    const es = new EventSource('/api/preprocess/events', { withCredentials: true });

    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as PreprocessSseEvent;

        if (data.type === 'snapshot' && data.jobs) {
          queryClient.setQueryData<{ jobs: PreprocessJobSummary[] }>(['preprocess-jobs'], {
            jobs: data.jobs
          });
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
      } catch {
        // Ignore malformed SSE packets
      }
    };

    return () => {
      es.close();
    };
  }, [enabled, queryClient]);
}
