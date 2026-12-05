"use client";
import { createContext, useContext } from "react";
import type { Me, Workspace } from "@/lib/types";

export type AppCtx = {
  me: Me;
  workspaces: Workspace[];
  workspace: Workspace;
  setWorkspaceId: (id: string) => void;
};
export const AppContext = createContext<AppCtx | null>(null);
export function useApp() {
  const v = useContext(AppContext);
  if (!v) throw new Error("useApp outside Shell");
  return v;
}
