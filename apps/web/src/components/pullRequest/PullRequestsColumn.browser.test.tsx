import type { PullRequestListState } from "@t3tools/contracts";
import { createRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PullRequestSearchInput } from "./PullRequestListFilters";
import { PullRequestsColumn } from "./PullRequestsColumn";

function renderColumn({
  state = "open",
  onState = vi.fn(),
  onRefresh = vi.fn(),
  locale,
}: {
  state?: PullRequestListState;
  onState?: (next: PullRequestListState) => void;
  onRefresh?: () => void;
  locale?: "en" | "zh";
} = {}) {
  const scrollRef = createRef<HTMLDivElement>();
  return render(
    <PullRequestsColumn
      refreshing={false}
      onRefresh={onRefresh}
      searchValue=""
      state={state}
      onState={onState}
      searchInput={
        <PullRequestSearchInput
          value=""
          label="Search pull requests"
          placeholder="Search pull requests"
          onChange={() => undefined}
          onSubmit={() => undefined}
        />
      }
      rightPanelControl={null}
      titlebarControls={null}
      rightPanelOpen={false}
      maximizedAway={false}
      listBody={<div />}
      scrollRef={scrollRef}
    />,
    locale ? { locale } : undefined,
  );
}

describe("PullRequestsColumn", () => {
  it("renders only the 3-state segmented control, search input, and refresh button", async () => {
    const onState = vi.fn();
    await using screen = await renderColumn({ state: "open", onState });

    const openBtn = screen.getByRole("button", { name: "Open" }).element() as HTMLButtonElement;
    const mergedBtn = screen.getByRole("button", { name: "Merged" }).element() as HTMLButtonElement;
    const allBtn = screen.getByRole("button", { name: "All" }).element() as HTMLButtonElement;

    expect(openBtn.getAttribute("aria-pressed")).toBe("true");
    expect(mergedBtn.getAttribute("aria-pressed")).toBe("false");
    expect(allBtn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("searchbox", { name: "Search pull requests" }).element()).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh pull requests" }).element()).toBeTruthy();

    expect(screen.container.querySelector('button[aria-label="Sort pull requests"]')).toBeNull();
    expect(screen.container.querySelector('button[aria-label="Filter by provider"]')).toBeNull();
    expect(
      screen.container.querySelector('button[aria-label="Saved pull request views"]'),
    ).toBeNull();
    expect(screen.container.textContent).not.toContain("Filters");

    await userEvent.click(openBtn);
    expect(onState).not.toHaveBeenCalled();

    await userEvent.click(mergedBtn);
    expect(onState).toHaveBeenCalledWith("merged");

    await userEvent.click(allBtn);
    expect(onState).toHaveBeenCalledWith("all");
  });

  it("renders Chinese labels for the 3-state segmented control", async () => {
    await using screen = await renderColumn({ state: "open", locale: "zh" });

    expect(screen.getByRole("button", { name: "未合并" }).element()).toBeTruthy();
    expect(screen.getByRole("button", { name: "已合并" }).element()).toBeTruthy();
    expect(screen.getByRole("button", { name: "全部" }).element()).toBeTruthy();
  });
});
