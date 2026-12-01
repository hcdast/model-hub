import { useCallback, useRef, useState } from 'react';
import type { DramaQuote } from '../services/drama-api';

interface RequestState {
  estimate?: { key: string; quote: DramaQuote };
  quoteError?: { key: string; message: string };
  submitting: boolean;
  submitError: string;
  attemptedQuote?: string;
  retry: number;
}
const initial: RequestState = { submitting: false, submitError: '', retry: 0 };

// Keep an in-flight request attached to its targets when the editor switches shots.
// Updates from an old response must never change the newly selected shot's controls.
export function useDramaGenerationState(scope: string) {
  const requests = useRef(new Map<string, RequestState>());
  const [, render] = useState(0);
  const read = useCallback(() => requests.current.get(scope) || initial, [scope]);
  const update = useCallback((patch: Partial<RequestState> | ((state: RequestState) => Partial<RequestState>)) => {
    const current = requests.current.get(scope) || initial;
    requests.current.set(scope, { ...current, ...(typeof patch === 'function' ? patch(current) : patch) });
    render(n => n + 1);
  }, [scope]);
  return { ...read(), read, update };
}
