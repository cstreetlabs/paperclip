import type { ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import type { AgentBridgeRouteGroup } from "@paperclipai/shared";
import { AgentBridgeAccessSettings } from "@/components/AgentBridgeAccessSettings";
import { queryKeys } from "@/lib/queryKeys";

// Fixtures mirror AgentBridgeAccessSettings.test.tsx.
const AGENT = { id: "agent-storybook-bridge", companyId: "company-storybook" };
const DESKTOP = 720;
const MOBILE = 360;

function Seed({ groups, children }: { groups: AgentBridgeRouteGroup[]; children: ReactNode }) {
  const queryClient = useQueryClient();
  queryClient.setQueryData(queryKeys.agents.bridgeAccess(AGENT.id), {
    agentId: AGENT.id,
    companyId: AGENT.companyId,
    groups,
  });
  return <>{children}</>;
}

function Harness({ groups, width }: { groups: AgentBridgeRouteGroup[]; width: number }) {
  return (
    <Seed groups={groups}>
      <div style={{ width, maxWidth: "100%" }}>
        <AgentBridgeAccessSettings agent={AGENT} />
      </div>
    </Seed>
  );
}

const meta: Meta<typeof Harness> = {
  id: "agents-agentbridgeaccesssettings",
  title: "Agents and reusable capabilities/Hiring, configuration, and organization/Permissions/Paperclip settings access",
  component: Harness,
  parameters: {
    layout: "padded",
    paperclip: {
      capabilities: ["agents/instructions"],
      implementation: "production",
      boundary: "fixtures",
    },
  },
};

export default meta;

type Story = StoryObj<typeof Harness>;

export const AllOff: Story = { args: { groups: [], width: DESKTOP } };
export const GoalsAndProjects: Story = { args: { groups: ["goals", "projects"], width: DESKTOP } };
export const AllOn: Story = {
  args: { groups: ["goals", "projects", "agents", "approvals", "task_recovery"], width: DESKTOP },
};
export const Mobile: Story = { args: { groups: ["goals"], width: MOBILE } };
