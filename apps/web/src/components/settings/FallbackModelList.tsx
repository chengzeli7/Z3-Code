import type { ModelSelection } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { useGT } from "gt-react";
import { ArrowUpIcon, ArrowDownIcon, Trash2Icon } from "lucide-react";
import { Button } from "../ui/button";

export function FallbackModelList({
  chain,
  saveChain,
  renderSelection,
}: {
  readonly chain: readonly ModelSelection[];
  readonly saveChain: (next: readonly ModelSelection[]) => void;
  readonly renderSelection: (current: ModelSelection, index: number) => ReactNode;
}) {
  const gt = useGT();
  return (
    <>
      {chain.map((current, index) => {
        const move = (offset: number) =>
          saveChain(chain.with(index, chain[index + offset]!).with(index + offset, current));
        const tiers = current.options?.filter(
          (option) =>
            option.value &&
            option.value !== "default" &&
            (/tier|speed|fast/i.test(option.id) ||
              /^(priority|ultrafast|persistent)$/i.test(String(option.value))),
        );
        return (
          <div
            key={JSON.stringify([current.instanceId, current.model, index])}
            className="flex min-w-0 flex-wrap items-center gap-1.5"
          >
            <span className="w-4 text-xs text-muted-foreground tabular-nums">{index + 1}</span>
            {renderSelection(current, index)}
            {tiers?.map((option) => (
              <span key={option.id} className="text-xs text-muted-foreground">
                {option.value === true ? option.id : String(option.value)}
              </span>
            ))}
            <div className="ms-auto flex items-center gap-1">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move up`}
                disabled={index === 0}
                onClick={() => move(-1)}
              >
                <ArrowUpIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Move down`}
                disabled={index === chain.length - 1}
                onClick={() => move(1)}
              >
                <ArrowDownIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove fallback model`}
                onClick={() => saveChain(chain.filter((_, i) => i !== index))}
              >
                <Trash2Icon />
              </Button>
            </div>
          </div>
        );
      })}
    </>
  );
}
