import { createRouter, RouterHistory } from "@tanstack/react-router";

import { readLastDesktopThread } from "./lastDesktopThread";
import { routeTree } from "./routeTree.gen";

export function getRouter(history: RouterHistory) {
  const { pathname, search, hash } = history.location;
  const saved = pathname === "/" && !search && !hash ? readLastDesktopThread() : null;
  if (saved) {
    history.replace(
      `/${encodeURIComponent(saved.environmentId)}/${encodeURIComponent(saved.threadId)}`,
    );
  }
  return createRouter({
    routeTree,
    history,
    context: {},
    defaultPreload: "intent",
  });
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
