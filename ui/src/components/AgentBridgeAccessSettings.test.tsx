// @vitest-environment jsdom
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ bridgeAccess: vi.fn(), updateBridgeAccess: vi.fn(), pushToast: vi.fn() }));
vi.mock("../api/agents", () => ({ agentsApi: { bridgeAccess: api.bridgeAccess, updateBridgeAccess: api.updateBridgeAccess } }));
vi.mock("../context/ToastContext", () => ({ useToastActions: () => ({ pushToast: api.pushToast }) }));

import { AgentBridgeAccessSettings } from "./AgentBridgeAccessSettings";

const agent = { id: "agent-1", companyId: "company-1" };

async function settle() {
  for (let i = 0; i < 8; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync(() => {});
  }
}

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  vi.resetAllMocks();
  // Like the server: a successful save changes what the next read returns.
  api.updateBridgeAccess.mockImplementation(async (agentId: string, groups: string[]) => {
    const saved = { agentId, companyId: "company-1", groups };
    api.bridgeAccess.mockResolvedValue(saved);
    return saved;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});

afterEach(() => {
  flushSync(() => root.unmount());
  client.clear();
  document.body.innerHTML = "";
});

function render(node: ReactNode) {
  flushSync(() => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
}

function switches() {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button[role=switch]")];
}

function switchFor(label: string) {
  return document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label} access"]`)!;
}

describe("AgentBridgeAccessSettings", () => {
  it("shows every group off by default with the next-run note", async () => {
    api.bridgeAccess.mockResolvedValue({ agentId: agent.id, companyId: agent.companyId, groups: [] });
    render(<AgentBridgeAccessSettings agent={agent} />);
    await settle();
    expect(document.body.textContent).toContain("Paperclip settings access");
    expect(document.body.textContent).toContain("Changes apply from the next run.");
    expect(document.body.textContent).toContain("Approve and reject stay with the board.");
    expect(switches().map((button) => button.getAttribute("aria-label"))).toEqual([
      "Goals access", "Projects access", "Agents access", "Approvals access", "Task recovery access",
    ]);
    expect(switches().every((button) => button.getAttribute("aria-checked") === "false")).toBe(true);
  });

  it("turns one group on and keeps the others", async () => {
    api.bridgeAccess.mockResolvedValue({ agentId: agent.id, companyId: agent.companyId, groups: ["projects"] });
    render(<AgentBridgeAccessSettings agent={agent} />);
    await settle();
    expect(switchFor("Projects").getAttribute("aria-checked")).toBe("true");
    switchFor("Goals").click();
    await settle();
    expect(api.updateBridgeAccess).toHaveBeenCalledWith(agent.id, ["goals", "projects"]);
    expect(switchFor("Goals").getAttribute("aria-checked")).toBe("true");
    expect(api.pushToast).toHaveBeenCalledWith(expect.objectContaining({ tone: "success" }));
  });

  it("turns a group off", async () => {
    api.bridgeAccess.mockResolvedValue({ agentId: agent.id, companyId: agent.companyId, groups: ["goals", "agents"] });
    render(<AgentBridgeAccessSettings agent={agent} />);
    await settle();
    switchFor("Goals").click();
    await settle();
    expect(api.updateBridgeAccess).toHaveBeenCalledWith(agent.id, ["agents"]);
    expect(switchFor("Goals").getAttribute("aria-checked")).toBe("false");
  });

  it("shows the server error and keeps the saved state when a save fails", async () => {
    api.bridgeAccess.mockResolvedValue({ agentId: agent.id, companyId: agent.companyId, groups: [] });
    api.updateBridgeAccess.mockRejectedValue(new Error("Only human permission managers can change Paperclip settings access"));
    render(<AgentBridgeAccessSettings agent={agent} />);
    await settle();
    switchFor("Goals").click();
    await settle();
    expect(api.pushToast).toHaveBeenCalledWith(expect.objectContaining({
      tone: "error", body: "Only human permission managers can change Paperclip settings access",
    }));
    expect(switchFor("Goals").getAttribute("aria-checked")).toBe("false");
  });

  it("shows a retry when loading fails", async () => {
    api.bridgeAccess.mockRejectedValueOnce(new Error("offline"));
    render(<AgentBridgeAccessSettings agent={agent} />);
    await settle();
    expect(document.body.querySelector("[role=alert]")?.textContent).toContain("Couldn’t load Paperclip settings access.");
    expect(switches()).toHaveLength(0);
    api.bridgeAccess.mockResolvedValue({ agentId: agent.id, companyId: agent.companyId, groups: [] });
    [...document.body.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click();
    await settle();
    expect(switches()).toHaveLength(5);
  });
});
