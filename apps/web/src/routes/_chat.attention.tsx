import { createFileRoute } from "@tanstack/react-router";

import { SidebarAttentionPage } from "../components/sidebar/SidebarAttentionPage";

export const Route = createFileRoute("/_chat/attention")({
  component: SidebarAttentionPage,
});
