import { ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ComposerBannerStack } from "../chat/ComposerBannerStack";
import { modelFallbackBannerItem } from "../chat/ComposerUsageLimits";
import { FallbackModelList } from "./FallbackModelList";

it("reorders whole choices and labels special tiers", async () => {
  const a = {
    instanceId: ProviderInstanceId.make("a"),
    model: "first",
    options: [{ id: "serviceTier", value: "priority" }],
  };
  const b = {
    instanceId: ProviderInstanceId.make("b"),
    model: "second",
    options: [{ id: "speed", value: "ultrafast" }],
  };
  const save = vi.fn();
  await render(
    <FallbackModelList chain={[a, b]} saveChain={save} renderSelection={(entry) => entry.model} />,
  );
  await expect.element(page.getByText("priority")).toBeVisible();
  await expect.element(page.getByText("ultrafast")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Move up" }).first()).toBeDisabled();
  await page.getByRole("button", { name: "Move down" }).first().click();
  expect(save).toHaveBeenCalledWith([b, a]);
  await page.getByRole("button", { name: "Remove fallback model" }).first().click();
  expect(save).toHaveBeenLastCalledWith([b]);
});

it("offers one switch-back action and a distinct dismiss action", async () => {
  const onUseDefault = vi.fn(),
    onDismiss = vi.fn();
  const item = modelFallbackBannerItem({
    defaultModelName: "A",
    fallbackModelName: "B",
    reason: "quota",
    resetsAt: null,
    timestampFormat: "locale",
    onUseDefault,
    onDismiss,
  });
  await render(<ComposerBannerStack items={[item]} />);
  await expect.element(page.getByText("Using B")).toBeVisible();
  await page.getByRole("button", { name: "Switch back to A" }).click();
  expect(onUseDefault).toHaveBeenCalledOnce();
  await page.getByRole("button", { name: "Dismiss fallback model notice" }).click();
  expect(onDismiss).toHaveBeenCalledOnce();
});
