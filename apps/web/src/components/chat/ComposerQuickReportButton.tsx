import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

// Exact prompt sent to the manager agent; agent prompts stay literal across locales.
export const GUAGUA_QUICK_REPORT_MESSAGE = "汇报";

export function ComposerQuickReportButton({
  disabled,
  busy,
  onQuickReport,
}: {
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onQuickReport: () => void;
}) {
  const gt = useGT();
  const label = gt({
    context: "verb, requests a status report from the manager",
  })`Report`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-composer-quick-report="true"
          disabled={disabled}
          aria-busy={busy || undefined}
          aria-label={label}
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            // Ignore repeated clicks within a browser double-click sequence.
            if (event.detail > 1 || disabled) return;
            onQuickReport();
          }}
        />
      }
      label={label}
    >
      <svg
        aria-hidden="true"
        className="size-[18px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M7 3.5h10a4.5 4.5 0 0 1 4.5 4.5v6a4.5 4.5 0 0 1-4.5 4.5H10l-5.5 3V18a4.5 4.5 0 0 1-2-4V8A4.5 4.5 0 0 1 7 3.5Z" />
        <path d="M7.5 9h9m-9 4h5.8" />
      </svg>
    </SharedTooltipTrigger>
  );
}
