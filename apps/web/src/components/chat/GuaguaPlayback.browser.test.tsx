import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { guaguaAvatarPresetMeta, xiaomiStillSrc } from "../../guaguaAvatarStore";
import { resolveStaticAvatarImageSrc } from "./chatAvatar.logic";
import { GuaguaAvatar } from "./GuaguaAvatar";
import { useGuaguaExpressions } from "./guaguaExpressions";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

function History({ text }: { text: string }) {
  const { rows } = useGuaguaExpressions(
    "thread",
    [
      {
        kind: "message",
        id: "old",
        showAssistantAvatar: true,
        message: { role: "assistant", runId: "a", text },
      },
      {
        kind: "message",
        id: "new",
        showAssistantAvatar: true,
        message: { role: "assistant", runId: "b", text: "failed" },
      },
    ] as MessagesTimelineRow[],
    true,
    null,
    false,
  );
  return (
    <div style={{ height: 100, overflow: "auto" }}>
      {rows.map(
        (row) =>
          row.kind === "message" && (
            <GuaguaAvatar key={row.id} size="md" src={row.guaguaAvatarSrc} animate />
          ),
      )}
      <GuaguaAvatar src={resolveStaticAvatarImageSrc(guaguaAvatarPresetMeta("xiaomi-wink").src)} />
      <div style={{ height: 500 }} />
    </div>
  );
}

it("plays only visible chat expressions and preserves the historical snapshot", async () => {
  const wink = resolveStaticAvatarImageSrc(guaguaAvatarPresetMeta("xiaomi-wink").src);
  const still = xiaomiStillSrc(wink);
  await using screen = await render(<History text="done" />);
  const [old, latest, fixed] = screen.container.querySelectorAll("img");
  const check = async (src: string | undefined) => {
    await expect.poll(() => old?.getAttribute("src")).toBe(src);
    await old!.decode();
    expect(old!.naturalWidth).toBeGreaterThan(0);
    expect(fixed?.getAttribute("src")).toBe(still);
  };
  await check(wink);
  await screen.rerender(<History text="failed" />);
  await check(wink);
  expect(latest?.getAttribute("src")).not.toBe(wink);
  const list = screen.container.querySelector("div")!;
  list.scrollTop = 300;
  await check(still);
  list.scrollTop = 0;
  await check(wink);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    document.dispatchEvent(new Event("visibilitychange"));
    await check(still);
  } finally {
    visibility.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
  }
  await check(wink);
});

it("stops and resumes playback when the motion preference changes", async () => {
  const query = "(prefers-reduced-motion: reduce)";
  const original = window.matchMedia.bind(window);
  const media = original(query);
  const preference = vi.spyOn(media, "matches", "get").mockReturnValue(true);
  const mock = vi
    .spyOn(window, "matchMedia")
    .mockImplementation((value) => (value === query ? media : original(value)));
  try {
    const wink = resolveStaticAvatarImageSrc(guaguaAvatarPresetMeta("xiaomi-wink").src);
    await using screen = await render(<GuaguaAvatar src={wink} animate />);
    const image = screen.container.querySelector("img")!;
    await image.decode();
    expect(image.getAttribute("src")).toBe(xiaomiStillSrc(wink));
    for (const reduced of [false, true]) {
      preference.mockReturnValue(reduced);
      media.dispatchEvent(new Event("change"));
      await expect
        .poll(() => image.getAttribute("src"))
        .toBe(reduced ? xiaomiStillSrc(wink) : wink);
    }
  } finally {
    mock.mockRestore();
    preference.mockRestore();
  }
});
