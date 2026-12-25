import { createFileRoute } from "@tanstack/react-router";
import { GatewaySettingsPanel } from "../components/settings/GatewaySettingsPanel";

export const Route = createFileRoute("/_chat/settings/gateway")({ component: GatewaySettingsPanel });
