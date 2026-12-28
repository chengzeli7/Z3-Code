import { createFileRoute } from "@tanstack/react-router";

import { waitForThreadIntent } from "../components/sidebar/useThreadIntentPrefetch";
import { resolveThreadRouteRef } from "../threadRoutes";

// _chat owns ChatView; omitting component avoids fetching an empty code-split chunk on entry.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  beforeLoad: ({ params, preload }) => {
    const ref = resolveThreadRouteRef(params);
    if (!preload && ref !== null) return waitForThreadIntent(ref);
  },
});
