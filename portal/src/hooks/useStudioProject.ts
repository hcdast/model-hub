import { useCallback, useEffect, useRef, useState } from 'react';
import { studioApi } from '../services/studio-api';
import type { StudioCommand, StudioProject, StudioView } from '../services/studio-api';
import { studioError } from '../components/Studio/StudioCommon';

export function useStudioProject(id: string) {
  const [view, setView] = useState<StudioView>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const current = useRef<StudioView>(), locked = useRef(false), mounted = useRef(true), generation = useRef(0);
  const accept = useCallback((value: StudioView) => { if (!mounted.current) return; if (current.current && value.project.id === current.current.project.id && value.project.revision < current.current.project.revision) return; current.current = value; setView(value); }, []);
  const acceptProject = useCallback((project: StudioProject) => accept({ project, candidates: current.current?.candidates || [], pendingSubmissions: current.current?.pendingSubmissions }), [accept]);
  const refresh = useCallback(async () => { const token = generation.current; const value = await studioApi.get(id); if (token === generation.current) accept(value); }, [id, accept]);
  useEffect(() => { mounted.current = true; current.current = undefined; setView(undefined); generation.current++; let timer: ReturnType<typeof setTimeout>, active = true;
    const poll = async () => { try { await refresh(); } catch (e) { if (active) setError(studioError(e)); } if (active) timer = setTimeout(() => void poll(), 3500); }; void poll();
    return () => { active = false; mounted.current = false; generation.current++; clearTimeout(timer); };
  }, [refresh]);
  const run = useCallback(async <T,>(action: (project: StudioProject) => Promise<T>, commit?: (result: T) => void): Promise<T | undefined> => {
    if (locked.current || !current.current) return undefined; locked.current = true; setBusy(true); setError('');
    try { const result = await action(current.current.project); if (mounted.current) commit?.(result); return result; }
    catch (e) { if (mounted.current) { setError(studioError(e)); try { await refresh(); } catch { /* Keep the original operation error visible. */ } } return undefined; }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  }, [refresh]);
  const command = useCallback((commands: StudioCommand[]) => run(p => studioApi.commands(p.id, p.revision, commands), acceptProject), [run, acceptProject]);
  return { view, busy, error, setError, refresh, run, command, accept, acceptProject };
}
