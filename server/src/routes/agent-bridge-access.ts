import { Router, type Request } from "express";
import { eq } from "drizzle-orm";
import { agents, type Db } from "@paperclipai/db";
import { isUuidLike, updateAgentBridgeAccessSchema } from "@paperclipai/shared";
import { badRequest, notFound } from "../errors.js";
import { validate } from "../middleware/validate.js";
import { readAgentBridgeAccess, updateAgentBridgeAccess } from "../services/agent-bridge-access.js";
import { assertAuthenticated, assertBoard, assertCompanyAccess, hasCompanyAccess } from "./authz.js";

/**
 * Per-agent Paperclip settings access: the extra callback-bridge route groups
 * a remote (SSH or sandbox) run of this agent may call. The server still
 * checks every bridged call with its normal rules. This endpoint is never on
 * any bridge route list, so a remote agent cannot reach it.
 */
export function agentBridgeAccessRoutes(db: Db) {
  const router = Router();
  async function target(req: Request) {
    const id = req.params.id as string;
    if (!isUuidLike(id)) throw badRequest("Agent ID must be a UUID");
    const [agent] = await db.select({ id: agents.id, companyId: agents.companyId }).from(agents).where(eq(agents.id, id));
    if (!agent || !hasCompanyAccess(req, agent.companyId)) throw notFound("Agent not found");
    assertCompanyAccess(req, agent.companyId);
    return agent;
  }
  router.get("/agents/:id/bridge-access", async (req, res) => {
    assertAuthenticated(req);
    const agent = await target(req);
    res.json(await readAgentBridgeAccess(db, req.actor, agent.companyId, agent.id));
  });
  router.put("/agents/:id/bridge-access", validate(updateAgentBridgeAccessSchema), async (req, res) => {
    assertAuthenticated(req);
    assertBoard(req);
    const agent = await target(req);
    res.json(await updateAgentBridgeAccess(db, req.actor, agent.companyId, agent.id, req.body));
  });
  return router;
}
