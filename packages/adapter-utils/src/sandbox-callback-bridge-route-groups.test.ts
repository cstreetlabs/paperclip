import { describe, expect, it, vi } from "vitest";
import { AGENT_BRIDGE_ROUTE_GROUPS } from "@paperclipai/shared";
import {
  DEFAULT_SANDBOX_CALLBACK_BRIDGE_ROUTE_ALLOWLIST,
  authorizeSandboxCallbackBridgeRequestWithRoutes,
} from "./sandbox-callback-bridge.js";
import {
  SANDBOX_CALLBACK_BRIDGE_NEVER_OFFERED_ROUTE_PATTERNS,
  SANDBOX_CALLBACK_BRIDGE_ROUTE_GROUPS,
  createSandboxCallbackBridgeRouteAuthorizer,
  formatSandboxCallbackBridgeGroupAllowedLog,
} from "./sandbox-callback-bridge-route-groups.js";

// Each group's routes, as concrete calls.
const GROUP_CALLS = {
  goals: [["POST", "/api/companies/co-1/goals"], ["PATCH", "/api/goals/goal-1"]],
  projects: [["POST", "/api/companies/co-1/projects"], ["PATCH", "/api/projects/project-1"]],
  agents: [["PATCH", "/api/agents/agent-1"]],
  approvals: [["POST", "/api/approvals/approval-1/resubmit"]],
  task_recovery: [["POST", "/api/issues/issue-1/recovery-actions/resolve"]],
} as const;

// Calls that stay closed for every group combination (board-only in the
// server, or too risky to offer).
const NEVER_OFFERED_CALLS = [
  ["PATCH", "/api/agents/agent-1/permissions"],
  ["PATCH", "/api/agents/agent-1/interaction-permissions"],
  ["PUT", "/api/agents/agent-1/bridge-access"],
  ["GET", "/api/agents/agent-1/instructions-bundle"],
  ["PUT", "/api/agents/agent-1/instructions-bundle/file"],
  ["POST", "/api/agents/agent-1/keys"],
  ["PATCH", "/api/agents/agent-1/budgets"],
  ["POST", "/api/agents/agent-1/pause"],
  ["POST", "/api/agents/agent-1/terminate"],
  ["DELETE", "/api/agents/agent-1"],
  ["DELETE", "/api/goals/goal-1"],
  ["DELETE", "/api/projects/project-1"],
  ["POST", "/api/approvals/approval-1/approve"],
  ["POST", "/api/approvals/approval-1/reject"],
  ["GET", "/api/companies/co-1/secrets"],
  ["POST", "/api/companies/co-1/secrets"],
  ["POST", "/api/companies/co-1/agents"],
  ["PATCH", "/api/companies/co-1"],
  ["POST", "/api/companies/co-1/invites"],
  ["GET", "/api/plugins"],
] as const;

const ALL_GROUPS = [...AGENT_BRIDGE_ROUTE_GROUPS];

describe("sandbox callback bridge route groups", () => {
  it("defines routes for exactly the shared group names", () => {
    expect(Object.keys(SANDBOX_CALLBACK_BRIDGE_ROUTE_GROUPS).sort()).toEqual([...AGENT_BRIDGE_ROUTE_GROUPS].sort());
    expect(Object.keys(GROUP_CALLS).sort()).toEqual([...AGENT_BRIDGE_ROUTE_GROUPS].sort());
  });

  it("answers exactly like the default allowlist when no group is on", () => {
    const authorizer = createSandboxCallbackBridgeRouteAuthorizer();
    const probes = [
      ...Object.values(GROUP_CALLS).flat(),
      ...NEVER_OFFERED_CALLS,
      ["GET", "/api/agents/me"],
      ["PATCH", "/api/issues/issue-1"],
      ["GET", "/api/goals/goal-1"],
    ] as const;
    for (const [method, path] of probes) {
      expect(authorizer.authorize({ method, path }), `${method} ${path}`)
        .toBe(authorizeSandboxCallbackBridgeRequestWithRoutes({ method, path }));
    }
    // Today these group routes are denied by the default list.
    for (const [method, path] of Object.values(GROUP_CALLS).flat()) {
      expect(authorizer.authorize({ method, path })).toBe(`Route not allowed: ${method} ${path}`);
    }
    expect(createSandboxCallbackBridgeRouteAuthorizer({ groups: [] }).enabledGroups).toEqual([]);
    expect(createSandboxCallbackBridgeRouteAuthorizer({ groups: null }).enabledGroups).toEqual([]);
  });

  it.each(AGENT_BRIDGE_ROUTE_GROUPS)("group %s opens its own routes and nothing more", (group) => {
    const onGroupAllowed = vi.fn();
    const authorizer = createSandboxCallbackBridgeRouteAuthorizer({ groups: [group], onGroupAllowed });
    expect(authorizer.enabledGroups).toEqual([group]);
    for (const [method, path] of GROUP_CALLS[group]) {
      expect(authorizer.authorize({ method, path }), `${method} ${path}`).toBeNull();
      expect(onGroupAllowed).toHaveBeenLastCalledWith({ group, method, path });
    }
    for (const [other, calls] of Object.entries(GROUP_CALLS)) {
      if (other === group) continue;
      for (const [method, path] of calls) {
        expect(authorizer.authorize({ method, path }), `${group} must not open ${method} ${path}`)
          .toBe(`Route not allowed: ${method} ${path}`);
      }
    }
  });

  it("keeps never-offered routes closed with every group on", () => {
    const authorizer = createSandboxCallbackBridgeRouteAuthorizer({ groups: ALL_GROUPS });
    for (const [method, path] of NEVER_OFFERED_CALLS) {
      expect(authorizer.authorize({ method, path }), `${method} ${path}`)
        .toBe(authorizeSandboxCallbackBridgeRequestWithRoutes({ method, path }));
      expect(authorizer.authorize({ method, path }), `${method} ${path}`).not.toBeNull();
    }
  });

  it("never lists a DELETE route or a never-offered route in a group", () => {
    for (const [group, rules] of Object.entries(SANDBOX_CALLBACK_BRIDGE_ROUTE_GROUPS)) {
      for (const rule of rules) {
        expect(rule.method, group).not.toBe("DELETE");
        expect(rule.path.source.startsWith("^"), `${group} ${rule.path} must be anchored`).toBe(true);
        expect(rule.path.source.endsWith("$"), `${group} ${rule.path} must be anchored`).toBe(true);
      }
    }
    for (const [group, calls] of Object.entries(GROUP_CALLS)) {
      for (const [, path] of calls) {
        for (const pattern of SANDBOX_CALLBACK_BRIDGE_NEVER_OFFERED_ROUTE_PATTERNS) {
          expect(pattern.test(path), `${group} route ${path} hits never-offered ${pattern}`).toBe(false);
        }
      }
    }
  });

  it("only adds routes: every default route stays open with every group on", () => {
    const authorizer = createSandboxCallbackBridgeRouteAuthorizer({ groups: ALL_GROUPS });
    const defaultSamples = [
      ["GET", "/api/agents/me"],
      ["PATCH", "/api/issues/issue-1"],
      ["POST", "/api/issues/issue-1/interactions/i-1/reject"],
      ["DELETE", "/api/routine-triggers/t-1"],
      ["PATCH", "/api/agents/agent-1/instructions-path"],
    ] as const;
    for (const [method, path] of defaultSamples) {
      expect(authorizeSandboxCallbackBridgeRequestWithRoutes({ method, path }), `${method} ${path}`).toBeNull();
      expect(authorizer.authorize({ method, path }), `${method} ${path}`).toBeNull();
    }
    expect(DEFAULT_SANDBOX_CALLBACK_BRIDGE_ROUTE_ALLOWLIST.length).toBeGreaterThan(0);
  });

  it("does not call the group hook for a route the default list already allows", () => {
    const onGroupAllowed = vi.fn();
    const authorizer = createSandboxCallbackBridgeRouteAuthorizer({ groups: ALL_GROUPS, onGroupAllowed });
    expect(authorizer.authorize({ method: "GET", path: "/api/goals/goal-1" })).toBeNull();
    expect(onGroupAllowed).not.toHaveBeenCalled();
  });

  it("ignores unknown, duplicate and non-string group names", () => {
    const authorizer = createSandboxCallbackBridgeRouteAuthorizer({
      groups: ["projects", "goals", "goals", "everything", 7 as unknown as string],
    });
    expect(authorizer.enabledGroups).toEqual(["goals", "projects"]);
    expect(authorizer.unknownGroups).toEqual(["everything"]);
    expect(authorizer.authorize({ method: "DELETE", path: "/api/agents/agent-1" })).not.toBeNull();
  });

  it("matches methods without case and ignores a query string", () => {
    const onGroupAllowed = vi.fn();
    const authorizer = createSandboxCallbackBridgeRouteAuthorizer({ groups: ["goals"], onGroupAllowed });
    expect(authorizer.authorize({ method: "patch", path: "/api/goals/goal-1?x=1" })).toBeNull();
    expect(onGroupAllowed).toHaveBeenCalledWith({ group: "goals", method: "PATCH", path: "/api/goals/goal-1" });
    // Path tricks do not reach a group route.
    expect(authorizer.authorize({ method: "PATCH", path: "/api/goals/goal-1/../../agents/a/permissions" })).not.toBeNull();
    expect(authorizer.authorize({ method: "PATCH", path: "/api/goals/" })).not.toBeNull();
  });

  it("formats the run-log line with method and path only", () => {
    expect(formatSandboxCallbackBridgeGroupAllowedLog({ group: "goals", method: "PATCH", path: "/api/goals/g-1" }))
      .toBe("[paperclip] bridge: allowed by group goals: PATCH /api/goals/g-1\n");
  });
});
