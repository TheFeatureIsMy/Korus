import { createFileRoute } from "@tanstack/react-router";
import { AccountPoolSettingsPanel } from "../components/settings/AccountPoolSettingsPanel";

export const Route = createFileRoute("/_chat/settings/account-pool")({
  component: AccountPoolSettingsPanel,
});
