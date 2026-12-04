import { z } from "zod";

/**
 * Named groups of extra Paperclip API routes that a board user can open for one
 * agent's remote (SSH or sandbox) runs. The callback bridge in
 * `@paperclipai/adapter-utils` owns the route list for each group; this module
 * owns only the names, the stored shape and the API contract.
 *
 * Every group is off by default. A group only removes the bridge's extra route
 * block. The server still checks each call with its normal permission rules.
 */
export const AGENT_BRIDGE_ROUTE_GROUPS = [
  "goals",
  "projects",
  "agents",
  "approvals",
  "task_recovery",
] as const;

export type AgentBridgeRouteGroup = (typeof AGENT_BRIDGE_ROUTE_GROUPS)[number];

/** The key inside `agents.permissions` that stores the enabled groups. */
export const AGENT_BRIDGE_ROUTE_GROUPS_PERMISSION_KEY = "bridgeRouteGroups";

export const agentBridgeRouteGroupSchema = z.enum(AGENT_BRIDGE_ROUTE_GROUPS);

export const updateAgentBridgeAccessSchema = z.object({
  groups: z.array(agentBridgeRouteGroupSchema).max(AGENT_BRIDGE_ROUTE_GROUPS.length * 4),
}).strict();

export type UpdateAgentBridgeAccess = z.infer<typeof updateAgentBridgeAccessSchema>;

export interface AgentBridgeAccessState {
  agentId: string;
  companyId: string;
  groups: AgentBridgeRouteGroup[];
}

/**
 * Read the enabled groups from a stored permissions record. Unknown names,
 * duplicates and wrong types are dropped, so a bad stored value fails closed
 * (fewer routes), never open. The result keeps the canonical group order.
 */
export function readAgentBridgeRouteGroups(permissions: unknown): AgentBridgeRouteGroup[] {
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) return [];
  const raw = (permissions as Record<string, unknown>)[AGENT_BRIDGE_ROUTE_GROUPS_PERMISSION_KEY];
  return normalizeAgentBridgeRouteGroups(raw);
}

/** Keep only known group names, once each, in canonical order. */
export function normalizeAgentBridgeRouteGroups(value: unknown): AgentBridgeRouteGroup[] {
  if (!Array.isArray(value)) return [];
  const requested = new Set(value.filter((entry): entry is string => typeof entry === "string"));
  return AGENT_BRIDGE_ROUTE_GROUPS.filter((group) => requested.has(group));
}
