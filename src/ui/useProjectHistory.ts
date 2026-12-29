import { useCallback, useRef, useState } from 'react';
import type { Project } from '../domain';

interface Revision {
  project: Project;
  loaded: Project;
  saved: Project;
}

interface History {
  past: Revision[];
  present: Revision;
  future: Revision[];
}

const LIMIT = 100;
function opened(project: Project): Revision {
  return { project, loaded: project, saved: project };
}

/** Keep the loaded baseline and export checkpoint with their document even
 * when undo crosses an import. Snapshots share immutable table rows. */
export function useProjectHistory(initial: () => Project) {
  const [history, setHistory] = useState<History>(() => ({
    past: [],
    present: opened(initial()),
    future: [],
  }));
  const ref = useRef(history);
  const commit = useCallback((next: History) => {
    ref.current = next;
    setHistory(next);
  }, []);
  const current = useCallback(() => ref.current.present.project, []);
  const revise = useCallback(
    (project: Project) => {
      const { past, present } = ref.current;
      commit({
        past: [...past.slice(-(LIMIT - 1)), present],
        present: { ...present, project },
        future: [],
      });
    },
    [commit],
  );
  const open = useCallback(
    (project: Project) => {
      const { past, present } = ref.current;
      commit({
        past: [...past.slice(-(LIMIT - 1)), present],
        present: opened(project),
        future: [],
      });
    },
    [commit],
  );
  const markExported = useCallback(
    (project: Project) => {
      const { past, present, future } = ref.current;
      if (project !== present.project) return;
      const update = (revision: Revision) =>
        revision.loaded === present.loaded ? { ...revision, saved: project } : revision;
      commit({ past: past.map(update), present: update(present), future: future.map(update) });
    },
    [commit],
  );
  const undo = useCallback(() => {
    const { past, present, future } = ref.current;
    if (!past.length) return false;
    commit({
      past: past.slice(0, -1),
      present: past[past.length - 1],
      future: [present, ...future],
    });
    return true;
  }, [commit]);
  const redo = useCallback(() => {
    const { past, present, future } = ref.current;
    if (!future.length) return false;
    commit({ past: [...past, present], present: future[0], future: future.slice(1) });
    return true;
  }, [commit]);
  return { history, current, revise, open, markExported, undo, redo };
}
