"use client";

import { createContext, useContext } from "react";
import useSWR from "swr";
import { get, type Workspace } from "@/lib/api";

export const WorkspaceContext = createContext<Workspace | null>(null);

/** The workspace in the address bar. Only for components inside the workspace layout. */
export function useWorkspace(): Workspace {
  const w = useContext(WorkspaceContext);
  if (!w) throw new Error("useWorkspace used outside a workspace");
  return w;
}

export const useWorkspaces = () => useSWR<Workspace[]>("/workspaces", get);

/** A list that belongs to the current workspace. */
export function useList<T>(kind: "tunnels" | "routes" | "api-keys" | "recordings" | "tests" | "faults" | "replay", refreshInterval = 0) {
  return useSWR<T[]>(`/${kind}?workspace_id=${useWorkspace().id}`, get, { refreshInterval });
}
