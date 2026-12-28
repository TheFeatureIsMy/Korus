import { createFileRoute } from "@tanstack/react-router";

import { GroupGuestPage } from "../components/groups/GroupGuestPage";

export const Route = createFileRoute("/group-guest")({
  component: GroupGuestPage,
});
