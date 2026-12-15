import { createContext, use, type Dispatch, type SetStateAction } from "react";

/**
 * Renderer-local header state shared by the independently rendered header and
 * detail slots. Keeps header controls outside the row's disclosure button.
 */
export interface ToolCardRenderState {
  readonly alternateDetailOpen: boolean;
  readonly setAlternateDetailOpen: Dispatch<SetStateAction<boolean>>;
}

export const ToolCardRenderStateContext = createContext<ToolCardRenderState>({
  alternateDetailOpen: false,
  setAlternateDetailOpen: () => undefined,
});

export function useToolCardRenderState(): ToolCardRenderState {
  return use(ToolCardRenderStateContext);
}
