import { AGENT_BRIDGE_ROUTE_GROUPS, type AgentBridgeRouteGroup } from "@paperclipai/shared";
import {
  DEFAULT_SANDBOX_CALLBACK_BRIDGE_ROUTE_ALLOWLIST,
  authorizeSandboxCallbackBridgeRequestWithRoutes,
  type SandboxCallbackBridgeRouteRule,
} from "./sandbox-callback-bridge.js";

/**
 * Extra routes a board user can open for one agent's remote runs, by group.
 *
 * Each group only removes the bridge's route block for these calls. The server
 * still checks every call with its normal actor permission rules (company
 * access, `agents:configure`, board-only parts, and so on). Keep each group
 * narrow, and never add `DELETE` routes or routes that change permissions,
 * secrets, keys, budgets, instructions, plugins or company membership: the
 * never-offered guard below denies those even if a group lists them.
 */
export const SANDBOX_CALLBACK_BRIDGE_ROUTE_GROUPS: Readonly<
  Record<AgentBridgeRouteGroup, readonly SandboxCallbackBridgeRouteRule[]>
> = {
  goals: [
    { method: "POST", path: /^\/api\/companies\/[^/]+\/goals$/ },
    { method: "PATCH", path: /^\/api\/goals\/[^/]+$/ },
  ],
  projects: [
    { method: "POST", path: /^\/api\/companies\/[^/]+\/projects$/ },
    { method: "PATCH", path: /^\/api\/projects\/[^/]+$/ },
  ],
  agents: [
    // `/api/agents/me` and other fixed sub-resources are separate routes; this
    // matches only the single-agent update route.
    { method: "PATCH", path: /^\/api\/agents\/[^/]+$/ },
  ],
  approvals: [
    // Approve and reject are board-only in the server, so they are not offered.
    { method: "POST", path: /^\/api\/approvals\/[^/]+\/resubmit$/ },
  ],
  task_recovery: [
    { method: "POST", path: /^\/api\/issues\/[^/]+\/recovery-actions\/resolve$/ },
  ],
};

/**
 * Routes that a group can never open. A request that matches one of these is
 * allowed only when the default allowlist already allows it.
 */
export const SANDBOX_CALLBACK_BRIDGE_NEVER_OFFERED_ROUTE_PATTERNS: readonly RegExp[] = [
  /\/(?:permissions|interaction-permissions|bridge-access)(?:\/|$)/,
  /\/(?:secrets?|secret-proposals?)(?:\/|$)/,
  /\/(?:keys|api-keys)(?:\/|$)/,
  /\/budgets?(?:\/|$)/,
  /\/instructions-bundle(?:\/|$)/,
  /\/(?:pause|resume|terminate|approve|reject|force-release)$/,
  /^\/api\/(?:plugins|connections|environments|instance|admin)(?:\/|$)/,
  /^\/api\/companies\/[^/]+\/(?:members|invites|secrets|connections|plugins|environments|settings)(?:\/|$)/,
];

export interface SandboxCallbackBridgeGroupAllowedEvent {
  group: AgentBridgeRouteGroup;
  method: string;
  /** The request path without its query string. */
  path: string;
}

export interface SandboxCallbackBridgeRouteAuthorizer {
  /** Return `null` to allow, or the denial reason. */
  authorize(request: { method: string; path: string }): string | null;
  /** Known groups that are on, in canonical order. */
  readonly enabledGroups: readonly AgentBridgeRouteGroup[];
  /** Requested names that are not known groups. They are ignored. */
  readonly unknownGroups: readonly string[];
}

function isNeverOffered(method: string, path: string): boolean {
  if (method === "DELETE") return true;
  return SANDBOX_CALLBACK_BRIDGE_NEVER_OFFERED_ROUTE_PATTERNS.some((pattern) => pattern.test(path));
}

function stripQuery(path: string): string {
  const index = path.indexOf("?");
  return index === -1 ? path : path.slice(0, index);
}

/**
 * Build the per-run route check. With no groups it answers exactly like the
 * default allowlist. Groups only add routes; they never remove a default route
 * and never open a never-offered route.
 */
export function createSandboxCallbackBridgeRouteAuthorizer(input: {
  groups?: readonly string[] | null;
  baseRoutes?: readonly SandboxCallbackBridgeRouteRule[];
  onGroupAllowed?: (event: SandboxCallbackBridgeGroupAllowedEvent) => void;
} = {}): SandboxCallbackBridgeRouteAuthorizer {
  const baseRoutes = input.baseRoutes ?? DEFAULT_SANDBOX_CALLBACK_BRIDGE_ROUTE_ALLOWLIST;
  const requested = new Set((input.groups ?? []).filter((group): group is string => typeof group === "string"));
  const enabledGroups = AGENT_BRIDGE_ROUTE_GROUPS.filter((group) => requested.has(group));
  const known = new Set<string>(AGENT_BRIDGE_ROUTE_GROUPS);
  const unknownGroups = [...requested].filter((group) => !known.has(group));
  const groupRules = enabledGroups.flatMap((group) =>
    SANDBOX_CALLBACK_BRIDGE_ROUTE_GROUPS[group].map((rule) => ({ group, rule })));

  return {
    enabledGroups,
    unknownGroups,
    authorize(request) {
      const baseDenial = authorizeSandboxCallbackBridgeRequestWithRoutes(request, baseRoutes);
      if (baseDenial === null || groupRules.length === 0) return baseDenial;
      const method = request.method.trim().toUpperCase();
      const path = stripQuery(request.path);
      if (isNeverOffered(method, path)) return baseDenial;
      const match = groupRules.find(({ rule }) => rule.method === method && rule.path.test(path));
      if (!match) return baseDenial;
      input.onGroupAllowed?.({ group: match.group, method, path });
      return null;
    },
  };
}

/** The single run-log line for a call that passed only because of a group. */
export function formatSandboxCallbackBridgeGroupAllowedLog(event: SandboxCallbackBridgeGroupAllowedEvent): string {
  return `[paperclip] bridge: allowed by group ${event.group}: ${event.method} ${event.path}\n`;
}
