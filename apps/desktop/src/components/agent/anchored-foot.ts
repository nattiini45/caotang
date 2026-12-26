import { createContext } from 'react';

/**
 * Whether the window holding the agent panel keeps the panel's foot against its bottom edge. There what sits above the Intent box
 * can change height without moving it (modern-interface.md §8.10); in a panel laid out from the top the same holds for what sits below.
 */
export const AnchoredFoot = createContext(false);
