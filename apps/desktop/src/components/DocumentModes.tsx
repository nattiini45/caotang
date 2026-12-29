import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const ModeTarget = createContext<HTMLElement | null | undefined>(undefined);
const SetModeTarget = createContext<((target: HTMLDivElement | null) => void) | null>(null);

/**
 * The document-mode contexts of the one workspace tree (shell/tree.tsx, #698), drawn as the same elements in both shells so a live
 * switch never remounts what is inside them. `separate` is Modern: a media view's document modes go to the outlet the top ornament
 * draws. Classic passes `false`, which is the same as having no provider at all: its media views keep their modes where they are.
 */
export function DocumentModeScope({ separate, children }: { separate: boolean; children: ReactNode }): ReactNode {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <SetModeTarget value={separate ? setTarget : null}>
      <ModeTarget value={separate ? target : undefined}>{children}</ModeTarget>
    </SetModeTarget>
  );
}

export function DocumentModeOutlet(): ReactNode {
  const setTarget = useContext(SetModeTarget);
  return <div className="document-mode-outlet" ref={setTarget} />;
}

export function useSeparateDocumentModes(): boolean {
  return useContext(ModeTarget) !== undefined;
}

export function DocumentModes({ children }: { children: ReactNode }): ReactNode {
  const target = useContext(ModeTarget);
  if (target === undefined) return children;
  return target === null ? null : createPortal(children, target);
}
