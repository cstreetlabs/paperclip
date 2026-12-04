import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AGENT_BRIDGE_ROUTE_GROUPS, type AgentBridgeRouteGroup } from "@paperclipai/shared";
import { agentsApi } from "../api/agents";
import { ApiError } from "../api/client";
import { useToastActions } from "../context/ToastContext";
import { queryKeys } from "../lib/queryKeys";
import { AgentPanel } from "./agent-detail/AgentPanels";
import { Button } from "./ui/button";
import { ToggleSwitch } from "./ui/toggle-switch";

export const AGENT_BRIDGE_ROUTE_GROUP_COPY: Record<AgentBridgeRouteGroup, { label: string; description: string }> = {
  goals: { label: "Goals", description: "Create and edit goals." },
  projects: {
    label: "Projects",
    description: "Create and edit projects. Visibility and workspace commands still need extra permission.",
  },
  agents: {
    label: "Agents",
    description: "Edit agent settings. Other agents only with Configure agents permission. Pause, terminate and budgets stay with the board.",
  },
  approvals: {
    label: "Approvals",
    description: "Resubmit its own approval requests. Approve and reject stay with the board.",
  },
  task_recovery: { label: "Task recovery", description: "Clear a recovery hold on a task." },
};

/**
 * Board-only switches for the extra Paperclip API routes this agent may call
 * from an SSH or sandbox run. The server still checks every call.
 */
export function AgentBridgeAccessSettings({ agent }: { agent: { id: string; companyId: string } }) {
  const client = useQueryClient();
  const { pushToast } = useToastActions();
  const key = queryKeys.agents.bridgeAccess(agent.id);
  const access = useQuery({ queryKey: key, queryFn: () => agentsApi.bridgeAccess(agent.id) });
  const save = useMutation({
    mutationFn: (groups: AgentBridgeRouteGroup[]) => agentsApi.updateBridgeAccess(agent.id, groups),
    onSuccess: (saved) => {
      client.setQueryData(key, saved);
      void client.invalidateQueries({ queryKey: queryKeys.agents.detail(agent.id) });
      pushToast({ title: "Paperclip settings access saved", body: "Changes apply from the agent's next run.", tone: "success" });
    },
    onError: (err) => {
      const message = err instanceof ApiError || err instanceof Error ? err.message : "Could not save Paperclip settings access";
      pushToast({ title: "Save failed", body: message, tone: "error" });
    },
  });

  let body: ReactNode;
  if (access.error) {
    body = <div role="alert" className="space-y-2 px-(--agent-detail-module-inset) py-2 text-sm">
      <p>Couldn’t load Paperclip settings access.</p>
      <Button variant="outline" size="sm" onClick={() => void access.refetch()}>Try again</Button>
    </div>;
  } else if (!access.data) {
    body = <p role="status" className="px-(--agent-detail-module-inset) py-2 text-sm text-muted-foreground">
      Loading Paperclip settings access…
    </p>;
  } else {
    const enabled = new Set(access.data.groups);
    body = <>
      <p className="px-(--agent-detail-module-inset) py-2 text-xs text-muted-foreground">
        Lets this agent change these Paperclip settings when it runs in an SSH or sandbox environment. Local runs
        are not affected. The server still checks every change. Changes apply from the next run.
      </p>
      {AGENT_BRIDGE_ROUTE_GROUPS.map((group) => {
        const copy = AGENT_BRIDGE_ROUTE_GROUP_COPY[group];
        const checked = enabled.has(group);
        return <div key={group} className="flex min-h-11 items-center justify-between gap-4 px-(--agent-detail-module-inset) py-2 text-sm">
          <div className="space-y-1">
            <div>{copy.label}</div>
            <p className="text-xs text-muted-foreground">{copy.description}</p>
          </div>
          <ToggleSwitch
            aria-label={`${copy.label} access`}
            checked={checked}
            disabled={save.isPending}
            onCheckedChange={() => {
              const next = AGENT_BRIDGE_ROUTE_GROUPS.filter((entry) => entry === group ? !checked : enabled.has(entry));
              save.mutate(next);
            }}
          />
        </div>;
      })}
    </>;
  }

  return <AgentPanel title="Paperclip settings access" aria-label="Paperclip settings access">
    <div className="flex flex-col pb-3">{body}</div>
  </AgentPanel>;
}
