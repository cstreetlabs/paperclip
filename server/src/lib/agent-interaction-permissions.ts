import { isDeepStrictEqual } from "node:util";
import { AGENT_BRIDGE_ROUTE_GROUPS_PERMISSION_KEY } from "@paperclipai/shared";
import { forbidden } from "../errors.js";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Keys inside `agents.permissions` that only their own board-only endpoint can
// change. Every other permissions write path keeps the saved value and rejects
// a different one, so no generic agent write (configure, hire, permissions)
// can grant them.
const SEPARATE_ENDPOINT_KEYS = [
  {
    key: "interactions",
    message: "Use PATCH /api/agents/:id/interaction-permissions to change interaction permissions",
    code: "agent_interaction_permissions_separate_endpoint",
  },
  {
    key: AGENT_BRIDGE_ROUTE_GROUPS_PERMISSION_KEY,
    message: "Use PUT /api/agents/:id/bridge-access to change Paperclip settings access",
    code: "agent_bridge_access_separate_endpoint",
  },
] as const;

export function preserveAgentInteractionPermissions(existing: unknown, incoming: unknown): Record<string, unknown> {
  const previous = record(existing), next = { ...record(incoming) };
  for (const { key, message, code } of SEPARATE_ENDPOINT_KEYS) {
    if (Object.hasOwn(next, key) && !isDeepStrictEqual(next[key], previous[key])) {
      throw forbidden(message, { code });
    }
    if (Object.hasOwn(previous, key)) next[key] = previous[key];
    else delete next[key];
  }
  return next;
}

export function assertNoInitialAgentInteractionPermissions(permissions: unknown) {
  const value = record(permissions);
  for (const { key, message, code } of SEPARATE_ENDPOINT_KEYS) {
    if (Object.hasOwn(value, key)) throw forbidden(message, { code });
  }
}
