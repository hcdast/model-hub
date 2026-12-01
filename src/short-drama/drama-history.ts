import type { DramaPlan } from './drama.types';

export const DRAMA_PLAN_MAX_BYTES = 2 * 1024 * 1024;
const HISTORY_MAX_BYTES = 6 * 1024 * 1024;
type Entry = { revision: number; plan: DramaPlan; savedAt: Date };
/** Multi-episode snapshots must stay comfortably below MongoDB's document size limit. */
export function boundedDramaHistory(history: Entry[], entry: Entry): Entry[] {
  const retained = [...history, entry].slice(-20), sizes = retained.map(item => Buffer.byteLength(JSON.stringify(item), 'utf8'));
  let bytes = sizes.reduce((total,size) => total + size, 0);
  while (retained.length > 1 && bytes > HISTORY_MAX_BYTES) { retained.shift(); bytes -= sizes.shift()!; }
  return retained;
}
