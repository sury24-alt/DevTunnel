"use client";

import { createContext, useCallback, useContext, useState } from "react";
import { toast } from "sonner";
import type {
  AccessLink,
  ApiKey,
  Exchange,
  FaultKind,
  Invite,
  RecordingCreated,
  ReplayDetail,
  Role,
  Route,
  Run,
  TestDetail,
  TestStep,
  Tunnel,
  Workspace,
} from "@/lib/api";
import {
  computeComparison,
  createInitialDemoState,
  DEMO_USER,
  generatePlaywrightCode,
  type DemoFault,
  type DemoRecording,
  type DemoState,
  type DemoWorkspaceData,
} from "@/lib/demo-data";

const toSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);

const emptyWorkspaceData = (): DemoWorkspaceData => ({
  tunnels: [],
  routes: [],
  members: [{ user_id: DEMO_USER.id, email: DEMO_USER.email, role: "owner", created_at: new Date().toISOString() }],
  invites: [],
  apiKeys: [],
  audit: [],
  recordings: [],
  requests: [],
  tests: [],
  replays: [],
  faults: [],
  metrics: {
    1: { hours: 1, step_seconds: 300, active_tunnels: 0, requests: 0, errors: 0, p95_ms: null, series: [] },
    24: { hours: 24, step_seconds: 3600, active_tunnels: 0, requests: 0, errors: 0, p95_ms: null, series: [] },
    168: { hours: 168, step_seconds: 21600, active_tunnels: 0, requests: 0, errors: 0, p95_ms: null, series: [] },
  },
});

export type DemoContextValue = {
  state: DemoState;
  workspace: Workspace;
  workspaceData: DemoWorkspaceData;
  /** Role currently previewed inside the demo UI. Does not grant real access. */
  previewRole: Role;
  setPreviewRole: (role: Role) => void;
  selectWorkspace: (id: string) => void;
  resetDemo: () => void;

  createWorkspace: (name: string, slug: string) => Workspace;
  updateWorkspace: (change: Partial<Pick<Workspace, "name" | "public" | "allow_public_tunnels" | "inspect_requests">>, message?: string) => void;
  deleteWorkspace: (id: string) => void;

  createDemoAccessLink: (address: string, ttlSeconds: number) => AccessLink;
  simulateOpen: (address: string) => void;

  createTunnel: (name: string) => Tunnel;
  deleteTunnel: (id: string) => void;

  createRoute: (input: { path_prefix: string; tunnel_id: string; strip_prefix: boolean }) => Route | null;
  updateRoute: (id: string, input: { tunnel_id: string; strip_prefix: boolean }) => Route | null;
  deleteRoute: (id: string) => void;

  inviteMember: (email: string, role: Role) => Invite & { url: string };
  cancelInvite: (id: string) => void;
  updateMemberRole: (userId: string, role: Role) => void;
  removeMember: (userId: string) => void;

  createApiKey: (name: string) => { key: ApiKey; secret: string };
  revokeApiKey: (id: string) => void;

  createRecording: (input: { title: string; tunnel_id: string | null; app_version: string | null; keep_inputs: boolean }) => RecordingCreated;
  finishRecording: (id: string) => void;
  deleteRecording: (id: string) => void;
  generateTest: (recordingId: string) => TestDetail | null;

  updateTestSteps: (id: string, steps: TestStep[]) => TestDetail | null;
  approveTest: (id: string) => TestDetail | null;
  runTest: (id: string) => void;
  deleteTest: (id: string) => void;

  createReplay: (input: {
    request_id: number;
    host: string;
    path: string;
    headers: [string, string][];
    body: string | null;
  }) => ReplayDetail | null;
  updateReplayIgnore: (id: string, ignore: string[]) => ReplayDetail | null;
  deleteReplay: (id: string) => void;

  startFault: (input: {
    tunnel_id: string | null;
    path_prefix: string;
    percent: number;
    minutes: number;
    kind: FaultKind;
    settings: Record<string, number>;
  }) => DemoFault;
  stopFault: (id: string) => void;
};

const DemoContext = createContext<DemoContextValue | null>(null);

export function DemoProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<DemoState>(() => createInitialDemoState());
  const [roleOverride, setRoleOverride] = useState<Role | null>(null);

  const activeWorkspace = state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? state.workspaces[0];
  const workspaceData = state.data[activeWorkspace.id];
  const previewRole = roleOverride ?? activeWorkspace.role;
  const workspace: Workspace = { ...activeWorkspace, role: previewRole };

  const mutateActive = useCallback(
    (
      updater: (wd: DemoWorkspaceData, ws: Workspace, seq: () => number) => DemoWorkspaceData,
      audit?: { action: string; target: string; detail?: Record<string, unknown> },
    ) => {
      setState((prev) => {
        const ws = prev.workspaces.find((w) => w.id === prev.activeWorkspaceId) ?? prev.workspaces[0];
        let counter = prev.nextSeq;
        const seq = () => ++counter;
        const current = prev.data[ws.id];
        let next = updater(current, ws, seq);
        if (audit) {
          next = {
            ...next,
            audit: [
              {
                id: seq(),
                actor_email: DEMO_USER.email,
                action: audit.action,
                target: audit.target,
                detail: { simulated: true, ...(audit.detail ?? {}) },
                ip: "198.51.100.1",
                created_at: new Date().toISOString(),
              },
              ...next.audit,
            ],
          };
        }
        return { ...prev, nextSeq: counter, data: { ...prev.data, [ws.id]: next } };
      });
    },
    [],
  );

  const selectWorkspace = useCallback((id: string) => {
    setState((prev) => (prev.workspaces.some((w) => w.id === id) ? { ...prev, activeWorkspaceId: id } : prev));
    setRoleOverride(null);
  }, []);

  const resetDemo = useCallback(() => {
    setState(createInitialDemoState());
    setRoleOverride(null);
    toast.success("Simulated: Sample data restored to defaults");
  }, []);

  const createWorkspace = useCallback((name: string, rawSlug: string): Workspace => {
    const slug = toSlug(rawSlug || name) || `demo-ws-${Date.now().toString(36)}`;
    const id = `ws-demo-${slug}-${Math.floor(Math.random() * 1000)}`;
    const created: Workspace = {
      id,
      name: name.trim() || slug,
      slug,
      public: false,
      allow_public_tunnels: false,
      inspect_requests: false,
      created_at: new Date().toISOString(),
      role: "owner",
      url: `https://${slug}.demo.example`,
    };
    setState((prev) => {
      const nextSeq = prev.nextSeq + 1;
      const wd = emptyWorkspaceData();
      wd.audit.push({
        id: nextSeq,
        actor_email: DEMO_USER.email,
        action: "workspace.create",
        target: created.name,
        detail: { simulated: true, slug: created.slug },
        ip: "198.51.100.1",
        created_at: created.created_at,
      });
      return {
        ...prev,
        nextSeq,
        activeWorkspaceId: id,
        workspaces: [...prev.workspaces, created],
        data: { ...prev.data, [id]: wd },
      };
    });
    setRoleOverride(null);
    toast.success(`Simulated: Created workspace "${created.name}"`);
    return created;
  }, []);

  const updateWorkspace = useCallback(
    (change: Partial<Pick<Workspace, "name" | "public" | "allow_public_tunnels" | "inspect_requests">>, message = "Simulated: Settings updated") => {
      setState((prev) => {
        const nextSeq = prev.nextSeq + 1;
        const ws = prev.workspaces.find((w) => w.id === prev.activeWorkspaceId) ?? prev.workspaces[0];
        const updated: Workspace = { ...ws, ...change };
        const wd = prev.data[ws.id];
        return {
          ...prev,
          nextSeq,
          workspaces: prev.workspaces.map((w) => (w.id === ws.id ? updated : w)),
          data: {
            ...prev.data,
            [ws.id]: {
              ...wd,
              audit: [
                {
                  id: nextSeq,
                  actor_email: DEMO_USER.email,
                  action: "workspace.update",
                  target: updated.name,
                  detail: { simulated: true, ...change },
                  ip: "198.51.100.1",
                  created_at: new Date().toISOString(),
                },
                ...wd.audit,
              ],
            },
          },
        };
      });
      toast.success(message);
    },
    [],
  );

  const deleteWorkspace = useCallback((id: string) => {
    const remaining = state.workspaces.filter((w) => w.id !== id);
    if (remaining.length === 0) {
      setState(createInitialDemoState());
      setRoleOverride(null);
      toast.info("Simulated: Last demo workspace deleted — sample data reset");
      return;
    }
    setState((prev) => {
      const next = prev.workspaces.filter((w) => w.id !== id);
      if (next.length === 0) return createInitialDemoState();
      const nextData = { ...prev.data };
      delete nextData[id];
      return {
        ...prev,
        activeWorkspaceId: next[0].id,
        workspaces: next,
        data: nextData,
      };
    });
    setRoleOverride(null);
    toast.success("Simulated: Workspace removed from this demo session");
  }, [state.workspaces]);

  const createDemoAccessLink = useCallback(
    (address: string, ttlSeconds: number): AccessLink => {
      const clean = address.replace(/\/$/, "");
      const link: AccessLink = {
        url: `${clean}/?access=sample-demo-link-not-valid`,
        expires_at: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
      };
      mutateActive((wd) => wd, {
        action: "access_link.create",
        target: address,
        detail: { ttl_seconds: ttlSeconds },
      });
      toast.success("Simulated: Created fictional access link (not valid on any real tunnel)");
      return link;
    },
    [mutateActive],
  );

  const simulateOpen = useCallback((address: string) => {
    toast.info(`Simulated: Opening ${address} is disabled in sample-data mode (no real tunnel).`);
  }, []);

  const createTunnel = useCallback(
    (rawName: string): Tunnel => {
      const name = toSlug(rawName) || `demo-service-${state.nextSeq}`;
      const tunnel: Tunnel = {
        id: `tun-demo-${state.nextSeq + 1}`,
        name,
        url: `https://${name}.demo.example`,
        ephemeral: false,
        public: false,
        local_port: null,
        created_by: DEMO_USER.email,
        created_at: new Date().toISOString(),
        last_seen_at: null,
        connected: false,
        connected_at: null,
        connected_by: null,
        agent_version: null,
      };
      mutateActive(
        (wd) => ({ ...wd, tunnels: [tunnel, ...wd.tunnels] }),
        { action: "tunnel.create", target: name },
      );
      toast.success(`Simulated: Reserved fictional tunnel "${name}"`);
      return tunnel;
    },
    [mutateActive, state.nextSeq],
  );

  const deleteTunnel = useCallback(
    (id: string) => {
      const target = workspaceData.tunnels.find((t) => t.id === id);
      mutateActive(
        (wd) => ({
          ...wd,
          tunnels: wd.tunnels.filter((t) => t.id !== id),
          routes: wd.routes.filter((r) => r.tunnel_id !== id),
        }),
        { action: "tunnel.delete", target: target?.name ?? id },
      );
      toast.success(`Simulated: Deleted ${target?.name ?? "tunnel"}`);
    },
    [mutateActive, workspaceData.tunnels],
  );

  const createRoute = useCallback(
    (input: { path_prefix: string; tunnel_id: string; strip_prefix: boolean }): Route | null => {
      const tunnel = workspaceData.tunnels.find((t) => t.id === input.tunnel_id);
      if (!tunnel) return null;
      const path = input.path_prefix.startsWith("/") ? input.path_prefix : `/${input.path_prefix}`;
      const route: Route = {
        id: `rt-demo-${state.nextSeq + 1}`,
        path_prefix: path,
        strip_prefix: path === "/" ? false : input.strip_prefix,
        tunnel_id: tunnel.id,
        tunnel_name: tunnel.name,
        connected: tunnel.connected,
      };
      mutateActive(
        (wd) => ({ ...wd, routes: [...wd.routes, route] }),
        { action: "route.create", target: path, detail: { tunnel: tunnel.name } },
      );
      toast.success(`Simulated: Added route ${path} → ${tunnel.name}`);
      return route;
    },
    [mutateActive, state.nextSeq, workspaceData.tunnels],
  );

  const updateRoute = useCallback(
    (id: string, input: { tunnel_id: string; strip_prefix: boolean }): Route | null => {
      const tunnel = workspaceData.tunnels.find((t) => t.id === input.tunnel_id);
      const existing = workspaceData.routes.find((r) => r.id === id);
      if (!tunnel || !existing) return null;
      const updated: Route = {
        ...existing,
        tunnel_id: tunnel.id,
        tunnel_name: tunnel.name,
        connected: tunnel.connected,
        strip_prefix: existing.path_prefix === "/" ? false : input.strip_prefix,
      };
      mutateActive(
        (wd) => ({ ...wd, routes: wd.routes.map((r) => (r.id === id ? updated : r)) }),
        { action: "route.update", target: existing.path_prefix, detail: { tunnel: tunnel.name } },
      );
      toast.success(`Simulated: Updated route ${existing.path_prefix}`);
      return updated;
    },
    [mutateActive, workspaceData.routes, workspaceData.tunnels],
  );

  const deleteRoute = useCallback(
    (id: string) => {
      const target = workspaceData.routes.find((r) => r.id === id);
      mutateActive(
        (wd) => ({ ...wd, routes: wd.routes.filter((r) => r.id !== id) }),
        { action: "route.delete", target: target?.path_prefix ?? id },
      );
      toast.success(`Simulated: Removed route ${target?.path_prefix ?? ""}`);
    },
    [mutateActive, workspaceData.routes],
  );

  const inviteMember = useCallback(
    (email: string, role: Role): Invite & { url: string } => {
      const id = `inv-demo-${state.nextSeq + 1}`;
      const invite = {
        id,
        email,
        role,
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        url: `https://devtunnel.demo.example/invite#sample-demo-invite-not-valid`,
      };
      mutateActive(
        (wd) => ({ ...wd, invites: [invite, ...wd.invites] }),
        { action: "invite.create", target: email, detail: { role } },
      );
      toast.success(`Simulated: Created fictional invitation for ${email}`);
      return invite;
    },
    [mutateActive, state.nextSeq],
  );

  const cancelInvite = useCallback(
    (id: string) => {
      const target = workspaceData.invites.find((i) => i.id === id);
      mutateActive(
        (wd) => ({ ...wd, invites: wd.invites.filter((i) => i.id !== id) }),
        { action: "invite.cancel", target: target?.email ?? id },
      );
      toast.success("Simulated: Invitation cancelled");
    },
    [mutateActive, workspaceData.invites],
  );

  const updateMemberRole = useCallback(
    (userId: string, role: Role) => {
      const target = workspaceData.members.find((m) => m.user_id === userId);
      mutateActive(
        (wd) => ({ ...wd, members: wd.members.map((m) => (m.user_id === userId ? { ...m, role } : m)) }),
        { action: "member.role", target: target?.email ?? userId, detail: { role } },
      );
      toast.success(`Simulated: ${target?.email ?? "Member"} is now ${role}`);
    },
    [mutateActive, workspaceData.members],
  );

  const removeMember = useCallback(
    (userId: string) => {
      const target = workspaceData.members.find((m) => m.user_id === userId);
      mutateActive(
        (wd) => ({ ...wd, members: wd.members.filter((m) => m.user_id !== userId) }),
        { action: "member.remove", target: target?.email ?? userId },
      );
      toast.success(`Simulated: Removed ${target?.email ?? "member"} from demo workspace`);
    },
    [mutateActive, workspaceData.members],
  );

  const createApiKey = useCallback(
    (name: string): { key: ApiKey; secret: string } => {
      const id = `sample_${state.nextSeq + 1}`;
      const key: ApiKey = {
        id,
        name: name.trim(),
        user_id: DEMO_USER.id,
        user_email: DEMO_USER.email,
        created_at: new Date().toISOString(),
        last_used_at: null,
      };
      const secret = `dtk_${id}_SAMPLE_ONLY_NOT_A_REAL_KEY`;
      mutateActive(
        (wd) => ({ ...wd, apiKeys: [key, ...wd.apiKeys] }),
        { action: "api_key.create", target: key.name },
      );
      toast.success("Simulated: Generated fictional placeholder key (not a real credential)");
      return { key, secret };
    },
    [mutateActive, state.nextSeq],
  );

  const revokeApiKey = useCallback(
    (id: string) => {
      const target = workspaceData.apiKeys.find((k) => k.id === id);
      mutateActive(
        (wd) => ({ ...wd, apiKeys: wd.apiKeys.filter((k) => k.id !== id) }),
        { action: "api_key.revoke", target: target?.name ?? id },
      );
      toast.success(`Simulated: Revoked fictional key ${target?.name ?? ""}`);
    },
    [mutateActive, workspaceData.apiKeys],
  );

  const createRecording = useCallback(
    (input: { title: string; tunnel_id: string | null; app_version: string | null; keep_inputs: boolean }): RecordingCreated => {
      const tunnel = input.tunnel_id ? workspaceData.tunnels.find((t) => t.id === input.tunnel_id) : null;
      const host = tunnel ? `${tunnel.name}.demo.example` : `${activeWorkspace.slug}.demo.example`;
      const id = `rec-demo-${state.nextSeq + 1}`;
      const now = new Date().toISOString();
      const recording: DemoRecording = {
        id,
        title: input.title,
        host,
        note: "Created in sample-data demo mode. No browser recording session was started.",
        status: "waiting",
        app_version: input.app_version,
        keep_inputs: input.keep_inputs,
        created_by: DEMO_USER.email,
        created_at: now,
        started_at: null,
        ended_at: null,
        steps: 0,
        errors: 0,
        start_url: null,
        user_agent: null,
        width: null,
        height: null,
        clock_offset_ms: 0,
        chunks: [],
        duration_ms: 0,
        recorded_steps: [],
        recorded_errors: [],
      };
      mutateActive(
        (wd) => ({ ...wd, recordings: [recording, ...wd.recordings] }),
        { action: "recording.create", target: input.title, detail: { host } },
      );
      toast.success("Simulated: Created fictional bug recording link");
      return {
        ...recording,
        url: `https://${host}/?record=sample-demo-recording-not-valid`,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      };
    },
    [activeWorkspace.slug, mutateActive, state.nextSeq, workspaceData.tunnels],
  );

  const finishRecording = useCallback(
    (id: string) => {
      mutateActive(
        (wd) => ({
          ...wd,
          recordings: wd.recordings.map((r) =>
            r.id === id ? { ...r, status: "complete", ended_at: new Date().toISOString() } : r,
          ),
        }),
        { action: "recording.finish", target: id },
      );
      toast.success("Simulated: Marked recording finished");
    },
    [mutateActive],
  );

  const deleteRecording = useCallback(
    (id: string) => {
      const target = workspaceData.recordings.find((r) => r.id === id);
      mutateActive(
        (wd) => ({ ...wd, recordings: wd.recordings.filter((r) => r.id !== id) }),
        { action: "recording.delete", target: target?.title ?? id },
      );
      toast.success("Simulated: Deleted recording from demo session");
    },
    [mutateActive, workspaceData.recordings],
  );

  const generateTest = useCallback(
    (recordingId: string): TestDetail | null => {
      const rec = workspaceData.recordings.find((r) => r.id === recordingId);
      if (!rec) return null;
      const steps: TestStep[] = rec.recorded_steps.map((s) => ({
        action:
          s.action === "navigate" || s.action === "upload"
            ? "goto"
            : (s.action as TestStep["action"]),
        targets: s.targets,
        target: 0,
        value: s.value,
      }));
      const id = `tst-demo-${state.nextSeq + 1}`;
      const test: TestDetail = {
        id,
        name: rec.title,
        host: rec.host,
        recording_id: rec.id,
        created_by: DEMO_USER.email,
        created_at: new Date().toISOString(),
        approved_at: null,
        approved_by: null,
        last_run: null,
        steps,
        notes: ["Generated locally in sample-data demo mode from fictional steps."],
        problems: steps.some((s) => s.action === "fill" && s.value === null)
          ? [{ step: steps.findIndex((s) => s.action === "fill" && s.value === null), message: "Add a fictional value for the hidden field before approving." }]
          : [],
        code: generatePlaywrightCode(rec.title, rec.host, steps),
        runs: [],
      };
      mutateActive(
        (wd) => ({ ...wd, tests: [test, ...wd.tests] }),
        { action: "test.create", target: test.name },
      );
      toast.success("Simulated: Generated draft test from fictional recording");
      return test;
    },
    [mutateActive, state.nextSeq, workspaceData.recordings],
  );

  const updateTestSteps = useCallback(
    (id: string, steps: TestStep[]): TestDetail | null => {
      const existing = workspaceData.tests.find((t) => t.id === id);
      if (!existing) return null;
      const next: TestDetail = {
        ...existing,
        steps,
        problems: [],
        code: generatePlaywrightCode(existing.name, existing.host, steps),
      };
      mutateActive((wd) => ({ ...wd, tests: wd.tests.map((t) => (t.id === id ? next : t)) }));
      toast.success("Simulated: Saved test steps in memory");
      return next;
    },
    [mutateActive, workspaceData.tests],
  );

  const approveTest = useCallback(
    (id: string): TestDetail | null => {
      const existing = workspaceData.tests.find((t) => t.id === id);
      if (!existing) return null;
      const next: TestDetail = {
        ...existing,
        approved_at: new Date().toISOString(),
        approved_by: DEMO_USER.email,
      };
      mutateActive(
        (wd) => ({ ...wd, tests: wd.tests.map((t) => (t.id === id ? next : t)) }),
        { action: "test.approve", target: existing.name },
      );
      toast.success("Simulated: Approved test (runs are simulated only)");
      return next;
    },
    [mutateActive, workspaceData.tests],
  );

  const runTest = useCallback(
    (id: string) => {
      const existing = workspaceData.tests.find((t) => t.id === id);
      if (!existing) return;
      const passed = existing.runs.length % 2 === 1;
      const now = new Date().toISOString();
      const run: Run = {
        id: `run-demo-${state.nextSeq + 1}`,
        status: passed ? "passed" : "failed",
        started_by: DEMO_USER.email,
        failed_step: passed ? null : Math.max(0, existing.steps.length - 1),
        message: passed
          ? "Simulated result: all fictional steps passed. No browser or worker was launched."
          : "Simulated result: final assertion differed from fictional expected value. No browser or worker was launched.",
        duration_ms: passed ? 2400 : 3100,
        artifacts: [],
        created_at: now,
        finished_at: now,
      };
      mutateActive(
        (wd) => ({
          ...wd,
          tests: wd.tests.map((t) => (t.id === id ? { ...t, last_run: run, runs: [run, ...t.runs] } : t)),
        }),
        { action: "test.run", target: existing.name, detail: { status: run.status } },
      );
      toast.success(`Simulated: Test run finished (${run.status})`);
    },
    [mutateActive, state.nextSeq, workspaceData.tests],
  );

  const deleteTest = useCallback(
    (id: string) => {
      const existing = workspaceData.tests.find((t) => t.id === id);
      mutateActive(
        (wd) => ({ ...wd, tests: wd.tests.filter((t) => t.id !== id) }),
        { action: "test.delete", target: existing?.name ?? id },
      );
      toast.success(`Simulated: Deleted ${existing?.name ?? "test"}`);
    },
    [mutateActive, workspaceData.tests],
  );

  const createReplay = useCallback(
    (input: {
      request_id: number;
      host: string;
      path: string;
      headers: [string, string][];
      body: string | null;
    }): ReplayDetail | null => {
      const origReq = workspaceData.requests.find((r) => r.id === input.request_id);
      if (!origReq) return null;
      const now = new Date().toISOString();
      const original: Exchange = {
        host: origReq.host,
        at: origReq.at,
        method: origReq.method,
        path: origReq.path,
        status: origReq.status,
        duration_ms: origReq.duration_ms,
        fault: origReq.fault,
        request: origReq.request,
        response: origReq.response,
      };
      const simulatedStatus = origReq.status >= 500 ? 200 : origReq.status;
      const result: Exchange = {
        host: input.host,
        at: now,
        method: origReq.method,
        path: input.path,
        status: simulatedStatus,
        duration_ms: Math.max(40, Math.round(origReq.duration_ms * 0.65)),
        fault: null,
        request: {
          headers: input.headers,
          body: input.body ? { type: "application/json", size: input.body.length, text: input.body, omitted: "" } : null,
        },
        response:
          origReq.status >= 500
            ? {
                headers: [["content-type", "application/json"]],
                body: {
                  type: "application/json",
                  size: 62,
                  text: JSON.stringify({ simulated: true, status: "recovered", total_cents: 6720 }, null, 2),
                  omitted: "",
                },
              }
            : origReq.response,
      };
      const comparison = computeComparison(original, result, []);
      const replay: ReplayDetail = {
        id: `rpl-demo-${state.nextSeq + 1}`,
        host: input.host,
        method: origReq.method,
        path: input.path,
        status: "done",
        message: "Simulated replay only — no HTTP request was sent over the network.",
        created_by: DEMO_USER.email,
        created_at: now,
        verdict: comparison.verdict,
        original,
        result,
        ignore: [],
        comparison,
      };
      mutateActive(
        (wd) => ({ ...wd, replays: [replay, ...wd.replays] }),
        { action: "request.replay", target: `${replay.method} ${replay.path}`, detail: { host: replay.host } },
      );
      toast.success("Simulated: Replay compared in memory (no real request sent)");
      return replay;
    },
    [mutateActive, state.nextSeq, workspaceData.requests],
  );

  const updateReplayIgnore = useCallback(
    (id: string, ignore: string[]): ReplayDetail | null => {
      const existing = workspaceData.replays.find((r) => r.id === id);
      if (!existing) return null;
      const clean = [...new Set(ignore.map((x) => x.trim()).filter(Boolean))];
      const comparison = existing.result ? computeComparison(existing.original, existing.result, clean) : null;
      const updated: ReplayDetail = {
        ...existing,
        ignore: clean,
        verdict: comparison?.verdict ?? existing.verdict,
        comparison,
      };
      mutateActive((wd) => ({ ...wd, replays: wd.replays.map((r) => (r.id === id ? updated : r)) }));
      return updated;
    },
    [mutateActive, workspaceData.replays],
  );

  const deleteReplay = useCallback(
    (id: string) => {
      mutateActive((wd) => ({ ...wd, replays: wd.replays.filter((r) => r.id !== id) }));
      toast.success("Simulated: Deleted replay from demo session");
    },
    [mutateActive],
  );

  const startFault = useCallback(
    (input: {
      tunnel_id: string | null;
      path_prefix: string;
      percent: number;
      minutes: number;
      kind: FaultKind;
      settings: Record<string, number>;
    }): DemoFault => {
      const tunnel = input.tunnel_id ? workspaceData.tunnels.find((t) => t.id === input.tunnel_id) : null;
      const host = tunnel ? `${tunnel.name}.demo.example` : `${activeWorkspace.slug}.demo.example`;
      const now = Date.now();
      const fault: DemoFault = {
        id: `flt-demo-${state.nextSeq + 1}`,
        host,
        path_prefix: input.path_prefix.startsWith("/") ? input.path_prefix : `/${input.path_prefix}`,
        percent: input.percent,
        kind: input.kind,
        settings: input.settings,
        hits: 0,
        created_by: DEMO_USER.email,
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + input.minutes * 60_000).toISOString(),
        active: true,
        initial_remaining_seconds: input.minutes * 60,
      };
      mutateActive(
        (wd) => ({ ...wd, faults: [fault, ...wd.faults] }),
        { action: "fault.start", target: `${fault.host} ${fault.path_prefix}`, detail: { kind: fault.kind } },
      );
      toast.success("Simulated: Added fictional fault rule (affects no real traffic)");
      return fault;
    },
    [activeWorkspace.slug, mutateActive, state.nextSeq, workspaceData.tunnels],
  );

  const stopFault = useCallback(
    (id: string) => {
      const existing = workspaceData.faults.find((f) => f.id === id);
      mutateActive(
        (wd) => ({
          ...wd,
          faults: wd.faults.map((f) => (f.id === id ? { ...f, active: false, expires_at: new Date().toISOString() } : f)),
        }),
        { action: "fault.stop", target: existing ? `${existing.host} ${existing.path_prefix}` : id },
      );
      toast.success("Simulated: Stopped fictional fault rule");
    },
    [mutateActive, workspaceData.faults],
  );

  return (
    <DemoContext
      value={{
        state,
        workspace,
        workspaceData,
        previewRole,
        setPreviewRole: setRoleOverride,
        selectWorkspace,
        resetDemo,
        createWorkspace,
        updateWorkspace,
        deleteWorkspace,
        createDemoAccessLink,
        simulateOpen,
        createTunnel,
        deleteTunnel,
        createRoute,
        updateRoute,
        deleteRoute,
        inviteMember,
        cancelInvite,
        updateMemberRole,
        removeMember,
        createApiKey,
        revokeApiKey,
        createRecording,
        finishRecording,
        deleteRecording,
        generateTest,
        updateTestSteps,
        approveTest,
        runTest,
        deleteTest,
        createReplay,
        updateReplayIgnore,
        deleteReplay,
        startFault,
        stopFault,
      }}
    >
      {children}
    </DemoContext>
  );
}

export function useDemo(): DemoContextValue {
  const ctx = useContext(DemoContext);
  if (!ctx) throw new Error("useDemo must be used inside DemoProvider");
  return ctx;
}
