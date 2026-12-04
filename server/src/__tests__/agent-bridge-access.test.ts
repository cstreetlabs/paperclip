import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agents, authUsers, companies, companyMemberships, createDb, closeFileStorageDb, principalPermissionGrants,
  EMBEDDED_POSTGRES_TEST_TIMEOUT_MS } from "@paperclipai/db";
import { updateAgentPermissionsSchema } from "@paperclipai/shared";
import type { AdapterExecutionTarget } from "@paperclipai/adapter-utils/execution-target";
import { agentBridgeAccessRoutes } from "../routes/agent-bridge-access.js";
import { errorHandler } from "../middleware/error-handler.js";
import { startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { agentService } from "../services/agents.js";
import { withPluginInteractionOrigin } from "../services/plugin-interaction-context.js";
import { stampAgentBridgeRouteGroups, updateAgentBridgeAccess } from "../services/agent-bridge-access.js";
import { assertNoInitialAgentInteractionPermissions, preserveAgentInteractionPermissions } from "../lib/agent-interaction-permissions.js";

describe("agent Paperclip settings access (bridge route groups)", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let storageHome: string;
  beforeAll(async () => {
    storageHome = await mkdtemp(join(tmpdir(), "bridge-access-home-"));
    vi.stubEnv("PAPERCLIP_HOME", storageHome);
    database = await startEmbeddedPostgresTestDatabase("agent-bridge-access-");
    db = createDb(database.connectionString);
  }, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS);
  afterAll(async () => {
    await closeFileStorageDb(db, 1);
    await db?.$client.end();
    await database?.cleanup();
    await rm(storageHome, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function seed() {
    const companyId = randomUUID(), agentId = randomUUID(), peerId = randomUUID(), userId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Bridge access", issuePrefix: `B${companyId.slice(0, 6)}` });
    await db.insert(authUsers).values({ id: userId, name: "Permission manager", email: `${userId}@example.com`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(agents).values([agentId, peerId].map(id => ({ id, companyId, name: id, adapterType: "process", status: "idle",
      permissions: { canCreateAgents: true, unrelated: "preserved" } })));
    await db.insert(companyMemberships).values([
      { companyId, principalType: "user", principalId: userId, membershipRole: "member", status: "active" },
      ...[agentId, peerId].map(principalId => ({ companyId, principalType: "agent", principalId, membershipRole: "member", status: "active" })),
    ]);
    await db.insert(principalPermissionGrants).values(["users:manage_permissions", "agents:read"].map(permissionKey => ({
      companyId, principalType: "user", principalId: userId, permissionKey,
    })));
    return { companyId, agentId, peerId, userId };
  }
  type Fixture = Awaited<ReturnType<typeof seed>>;
  const board = (f: Fixture): express.Request["actor"] => ({ type: "board", source: "session", userId: f.userId,
    companyIds: [f.companyId], memberships: [{ companyId: f.companyId, membershipRole: "member", status: "active" }] });
  const agentActor = (f: Fixture): express.Request["actor"] => ({ type: "agent", source: "agent_key", agentId: f.agentId, companyId: f.companyId });
  function app(identity: express.Request["actor"]) {
    const api = express();
    api.use(express.json());
    api.use((req, _res, next) => { req.actor = identity; next(); });
    api.use("/api", agentBridgeAccessRoutes(db));
    api.use(errorHandler);
    return api;
  }
  const path = (f: Fixture, agentId = f.agentId) => `/api/agents/${agentId}/bridge-access`;
  const read = (agentId: string) => db.select().from(agents).where(eq(agents.id, agentId)).then(rows => rows[0]!);

  it("is off by default, saves a canonical list, audits before/after, and clears with an empty list", async () => {
    const f = await seed(), api = app(board(f));
    const initial = await read(f.agentId);
    const empty = await request(api).get(path(f));
    expect(empty.status, empty.text).toBe(200);
    expect(empty.body).toEqual({ agentId: f.agentId, companyId: f.companyId, groups: [] });

    const saved = await request(api).put(path(f)).send({ groups: ["projects", "goals", "goals"] });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.groups).toEqual(["goals", "projects"]);
    expect((await read(f.agentId)).permissions).toEqual({ ...initial.permissions, bridgeRouteGroups: ["goals", "projects"] });
    expect((await read(f.peerId)).permissions).not.toHaveProperty("bridgeRouteGroups");
    expect((await request(api).get(path(f))).body.groups).toEqual(["goals", "projects"]);

    const cleared = await request(api).put(path(f)).send({ groups: [] });
    expect(cleared.status, cleared.text).toBe(200);
    expect(cleared.body.groups).toEqual([]);
    expect((await read(f.agentId)).permissions).toEqual(initial.permissions);

    const audit = await db.select().from(activityLog)
      .where(and(eq(activityLog.entityId, f.agentId), eq(activityLog.action, "agent.bridge_access_updated")));
    expect(audit).toHaveLength(2);
    expect(audit.every(row => row.actorType === "user" && row.actorId === f.userId)).toBe(true);
    expect(audit.map(row => row.details)).toEqual(expect.arrayContaining([
      { before: [], after: ["goals", "projects"] },
      { before: ["goals", "projects"], after: [] },
    ]));
  });

  it("denies agents (the CEO too), plugin origins, other companies and users without permission management", async () => {
    const f = await seed(), foreign = await seed();
    await db.update(agents).set({ role: "ceo" }).where(eq(agents.id, f.agentId));
    expect((await request(app(agentActor(f))).get(path(f))).status).toBe(200);
    expect((await request(app(agentActor(f))).put(path(f)).send({ groups: ["goals"] })).status).toBe(403);
    expect((await request(app(agentActor(f))).put(path(f, f.peerId)).send({ groups: ["goals"] })).status).toBe(403);
    expect((await request(app(board(foreign))).put(path(f)).send({ groups: ["goals"] })).status).toBe(404);
    await expect(withPluginInteractionOrigin({ companyId: f.companyId, agentId: f.peerId }, () =>
      updateAgentBridgeAccess(db, board(f), f.companyId, f.agentId, { groups: ["goals"] })))
      .rejects.toMatchObject({ status: 403 });
    await db.delete(principalPermissionGrants).where(and(eq(principalPermissionGrants.principalId, f.userId),
      eq(principalPermissionGrants.permissionKey, "users:manage_permissions")));
    expect((await request(app(board(f))).put(path(f)).send({ groups: ["goals"] })).status).toBe(403);
    expect((await read(f.agentId)).permissions).not.toHaveProperty("bridgeRouteGroups");
  });

  it("rejects bad input and pending hires without side effects", async () => {
    const f = await seed(), api = app(board(f));
    for (const body of [{}, { groups: "goals" }, { groups: ["everything"] }, { groups: ["goals"], extra: true }]) {
      expect((await request(api).put(path(f)).send(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await request(api).put("/api/agents/not-a-uuid/bridge-access").send({ groups: [] })).status).toBe(400);
    await db.update(agents).set({ status: "pending_approval" }).where(eq(agents.id, f.agentId));
    expect((await request(api).put(path(f)).send({ groups: ["goals"] })).status).toBe(409);
    expect((await read(f.agentId)).permissions).not.toHaveProperty("bridgeRouteGroups");
  });

  it("cannot be granted through the permissions, configuration or hire paths", async () => {
    const f = await seed();
    expect(updateAgentPermissionsSchema.safeParse({ canCreateAgents: true, canAssignTasks: true, bridgeRouteGroups: ["goals"] }).success)
      .toBe(false);
    expect(() => assertNoInitialAgentInteractionPermissions({ bridgeRouteGroups: ["goals"] })).toThrow(/bridge-access/);
    expect(() => preserveAgentInteractionPermissions({}, { bridgeRouteGroups: ["goals"] })).toThrow(/bridge-access/);

    await expect(agentService(db).updatePermissions(f.agentId, { canCreateAgents: true, bridgeRouteGroups: ["goals"] }))
      .rejects.toMatchObject({ status: 403 });
    expect((await read(f.agentId)).permissions).not.toHaveProperty("bridgeRouteGroups");

    // A saved grant survives other permission and configuration saves.
    expect((await request(app(board(f))).put(path(f)).send({ groups: ["agents"] })).status).toBe(200);
    await agentService(db).updatePermissions(f.agentId, { canCreateAgents: false });
    await agentService(db).update(f.agentId, { permissions: { canCreateSkills: true } }, { recordRevision: { createdByUserId: f.userId } });
    expect((await read(f.agentId)).permissions.bridgeRouteGroups).toEqual(["agents"]);
    await expect(agentService(db).update(f.agentId, { permissions: { bridgeRouteGroups: ["agents", "goals"] } },
      { recordRevision: { createdByUserId: f.userId } })).rejects.toMatchObject({ status: 403 });
    expect((await read(f.agentId)).permissions.bridgeRouteGroups).toEqual(["agents"]);
  });

  it("stamps fresh groups on remote run targets only, and fails closed on bad stored data", async () => {
    const f = await seed();
    const sshTarget = (): AdapterExecutionTarget => ({ kind: "remote", transport: "ssh", remoteCwd: "/w",
      spec: { host: "h", port: 22, username: "u", remoteCwd: "/w" } as never });
    const local: AdapterExecutionTarget = { kind: "local" };

    const before = sshTarget();
    await stampAgentBridgeRouteGroups(db, { agentId: f.agentId, companyId: f.companyId, target: before });
    expect(before.kind === "remote" && before.callbackBridgeRouteGroups).toEqual([]);

    await updateAgentBridgeAccess(db, board(f), f.companyId, f.agentId, { groups: ["goals"] });
    const after = sshTarget();
    await stampAgentBridgeRouteGroups(db, { agentId: f.agentId, companyId: f.companyId, target: after });
    expect(after.kind === "remote" && after.callbackBridgeRouteGroups).toEqual(["goals"]);

    await stampAgentBridgeRouteGroups(db, { agentId: f.agentId, companyId: f.companyId, target: local });
    expect(local).toEqual({ kind: "local" });
    await stampAgentBridgeRouteGroups(db, { agentId: f.agentId, companyId: f.companyId, target: null });

    // Another company's id never reads this agent's groups.
    const foreign = sshTarget();
    await stampAgentBridgeRouteGroups(db, { agentId: f.agentId, companyId: randomUUID(), target: foreign });
    expect(foreign.kind === "remote" && foreign.callbackBridgeRouteGroups).toEqual([]);

    await db.update(agents).set({ permissions: { bridgeRouteGroups: ["goals", "everything", 3] } }).where(eq(agents.id, f.peerId));
    const peer = sshTarget();
    await stampAgentBridgeRouteGroups(db, { agentId: f.peerId, companyId: f.companyId, target: peer });
    expect(peer.kind === "remote" && peer.callbackBridgeRouteGroups).toEqual(["goals"]);
  });
});
