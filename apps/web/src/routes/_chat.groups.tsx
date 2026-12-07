import { createFileRoute } from "@tanstack/react-router";

import { GroupChatPanel } from "../components/groups/GroupChatPanel";

export const Route = createFileRoute("/_chat/groups")({
  component: GroupChatPanel,
});
