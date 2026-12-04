import { and, eq } from "drizzle-orm";
import { agents, type Db } from "@paperclipai/db";
import {
  AGENT_BRIDGE_ROUTE_GROUPS_PERMISSION_KEY,
  normalizeAgentBridgeRouteGroups,
  readAgentBridgeRouteGroups,
  updateAgentBridgeAccessSchema,
  type AgentBridgeAccessState,
  type UpdateAgentBridgeAccess,
} from "@paperclipai/shared";
import type { AdapterExecutionTarget } from "@paperclipai/adapter-utils/execution-target";
import { conflict, forbidden, notFound } from "../errors.js";
import { accessService } from "./access.js";
import type { AuthorizationActor } from "./authorization.js";
import { logActivity, publishActivity, type ActivityPublication } from "./activity-log.js";
import { currentPluginInteractionOrigin } from "./plugin-interaction-context.js";

function state(agent: { id: string; companyId: string; permissions: Record<string, unknown> }): AgentBridgeAccessState {
  return { agentId: agent.id, companyId: agent.companyId, groups: readAgentBridgeRouteGroups(agent.permissions) };
}

export async function readAgentBridgeAccess(db: Db, actor: AuthorizationActor, companyId: string, agentId: string) {
  const decision = await accessService(db).decide({ actor, action: "agent_config:read",
    resource: { type: "agent", companyId, agentId }, scope: { agentId, targetAgentId: agentId } });
  if (!decision.allowed) throw forbidden(decision.explanation);
  const [agent] = await db.select({ id: agents.id, companyId: agents.companyId, permissions: agents.permissions })
    .from(agents).where(and(eq(agents.id, agentId), eq(agents.companyId, companyId)));
  if (!agent) throw notFound("Agent not found");
  return state(agent);
}

/**
 * Replace the agent's Paperclip settings access groups. Human permission
 * managers only: an agent (the CEO agent too) can never grant groups to itself
 * or to another agent. The new list applies from the agent's next run.
 */
export async function updateAgentBridgeAccess(db: Db, actor: AuthorizationActor, companyId: string,
  agentId: string, input: UpdateAgentBridgeAccess) {
  if (actor.type !== "board" || currentPluginInteractionOrigin()) {
    throw forbidden("Only human permission managers can change Paperclip settings access");
  }
  const groups = normalizeAgentBridgeRouteGroups(updateAgentBridgeAccessSchema.parse(input).groups);
  const publications: ActivityPublication[] = [];
  const result = await db.transaction(async tx => {
    const transactionDb = tx as unknown as Db;
    const decision = await accessService(transactionDb).decide({ actor, action: "users:manage_permissions",
      resource: { type: "company", companyId } });
    if (!decision.allowed) throw forbidden(decision.explanation);
    const [agent] = await tx.select().from(agents)
      .where(and(eq(agents.id, agentId), eq(agents.companyId, companyId))).for("update");
    if (!agent) throw notFound("Agent not found");
    if (agent.status === "pending_approval") throw conflict("Pending approval agent permissions cannot be changed before board approval");
    const before = readAgentBridgeRouteGroups(agent.permissions);
    const permissions = { ...agent.permissions };
    if (groups.length) permissions[AGENT_BRIDGE_ROUTE_GROUPS_PERMISSION_KEY] = groups;
    else delete permissions[AGENT_BRIDGE_ROUTE_GROUPS_PERMISSION_KEY];
    await tx.update(agents).set({ permissions, updatedAt: new Date() }).where(eq(agents.id, agentId));
    await logActivity(transactionDb, { companyId, actorType: "user", actorId: actor.userId ?? "local-board",
      action: "agent.bridge_access_updated", entityType: "agent", entityId: agentId,
      details: { before, after: groups } }, publications);
    return state({ ...agent, permissions });
  });
  for (const publication of publications) publishActivity(publication);
  return result;
}

/**
 * Put the agent's current groups on a remote run target. Read fresh from the
 * database for each run, so a board change applies from the next run. Local
 * targets do not use the bridge and are left unchanged. A read error fails
 * closed: the run keeps the default route list.
 */
export async function stampAgentBridgeRouteGroups(
  db: Db,
  input: { agentId: string; companyId: string; target: AdapterExecutionTarget | null | undefined },
): Promise<void> {
  const target = input.target;
  if (!target || target.kind !== "remote") return;
  let groups: string[] = [];
  try {
    const [row] = await db.select({ permissions: agents.permissions }).from(agents)
      .where(and(eq(agents.id, input.agentId), eq(agents.companyId, input.companyId)));
    groups = readAgentBridgeRouteGroups(row?.permissions);
  } catch {
    groups = [];
  }
  target.callbackBridgeRouteGroups = groups;
}
