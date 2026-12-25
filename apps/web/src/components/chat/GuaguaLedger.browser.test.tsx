import type { ManagerTodo } from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { FeishuNotes, PromiseDetails, useLedgerStatus } from "./GuaguaLedger";

const promise = {
  person: "Rian",
  todo: "查生图尺寸",
  quote: "段落生图尺寸很奇怪",
  link: "https://applink.feishu.cn/client/chat/open?openChatId=oc_1",
  chased: false,
  finding: null as string | null,
  draft: null as string | null,
};
const todo = (
  phase: "promise" | "asked" | "reply",
  more: Partial<typeof promise> = {},
  overdue = false,
) =>
  ({
    id: "T350",
    revision: 4,
    group: "working",
    title: "【飞书】答复Rian：查生图尺寸",
    status: null,
    threadId: null,
    ledger: {
      phase,
      overdue,
      note: null,
      waitKind: null,
      waitFor: null,
      changedAt: null,
      question: null,
      facts: [],
      promise: { ...promise, ...more },
    },
  }) satisfies ManagerTodo;

function Status({ item }: { item: ManagerTodo }) {
  const status = useLedgerStatus();
  return <output>{status(item.ledger!)}</output>;
}

const query = (selector: string) => document.querySelector<HTMLElement>(selector);

it("offers an investigation for a promise and only a copy for the finished answer", async () => {
  await page.viewport(360, 640);
  const update = vi.fn(async () => ({ status: "ok" }));
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  {
    await using _app = await render(<PromiseDetails todo={todo("promise")} update={update} />, {
      locale: "zh",
    });
    expect(query("blockquote")!.textContent).toBe("段落生图尺寸很奇怪");
    expect(query("a")!.getAttribute("href")).toBe(promise.link);
    // Putting it off only makes sense once it has asked for attention.
    expect(query('[data-ledger-action="snooze"]')).toBeNull();
    const button = query('[data-ledger-action="investigate"]')!;
    expect(button.textContent).toBe("让 AI 查");
    await act(() => button.click());
    expect(update).toHaveBeenCalledExactlyOnceWith({
      action: "investigate",
      id: "T350",
      revision: 4,
    });
  }
  {
    const late = { ...todo("promise", { chased: true }), group: "decision" as const };
    await using _app = await render(<PromiseDetails todo={late} update={update} />, {
      locale: "zh",
    });
    expect(query('[data-ledger-action="snooze"]')!.textContent).toBe("3 小时后再提醒");
    await act(() => query('[data-ledger-action="snooze"]')!.click());
    expect(update).toHaveBeenLastCalledWith({ action: "snooze", id: "T350", revision: 4 });
  }
  const ready = todo("reply", { finding: "比例写死", draft: "是比例写死了，已修" });
  await using _app = await render(<PromiseDetails todo={ready} update={update} />, {
    locale: "zh",
  });
  expect(query('[data-ledger-action="investigate"]')).toBeNull();
  expect(query("[data-promise-draft]")!.textContent).toBe("是比例写死了，已修");
  await act(() => query("[data-promise-copy]")!.click());
  await vi.waitFor(() => expect(copied).toHaveBeenCalledWith("是比例写死了，已修"));
  await vi.waitFor(() => expect(query("[data-promise-copy]")!.textContent).toBe("已复制"));
  expect(update).toHaveBeenCalledTimes(2);
});

it("hides writes without permission and refuses links that do not lead to Feishu", async () => {
  const odd = todo("promise", { link: "https://feishu.cn.example.com/x" });
  await using _app = await render(<PromiseDetails todo={odd} update={null} />, { locale: "zh" });
  expect(query("[data-ledger-promise]")).not.toBeNull();
  expect(query("button")).toBeNull();
  expect(query("a")).toBeNull();
});

it("says where a promise stands", async () => {
  for (const [item, text] of [
    [todo("promise"), "答应了，还没给结果"],
    [todo("promise", {}, true), "一小时前答应的，还没给结果"],
    [todo("promise", { chased: true }), "对方在催"],
    [todo("asked"), "已交给小米粥去查"],
    [todo("reply"), "查完了，可以回复"],
  ] as const) {
    await using _app = await render(<Status item={item} />, { locale: "zh" });
    expect(query("output")!.textContent).toBe(text);
  }
});

it("lists what is good to know and clears it in one press", async () => {
  const update = vi.fn(async () => ({ status: "ok" }));
  const note = (id: string, kind: "know" | "answer", place: string) => ({
    id,
    kind,
    place,
    person: "Rian",
    summary: "接口可用 " + id,
    link: null,
    taskId: null,
    at: "2026-12-25T01:00:00.000Z",
  });
  await using _app = await render(
    <FeishuNotes
      notes={[note("om_1", "know", "Rian"), note("om_2", "answer", "安卓群")]}
      update={update}
    />,
    { locale: "zh" },
  );
  const rows = [...document.querySelectorAll("[data-feishu-note]")].map((row) => row.textContent);
  expect(rows).toEqual(["Rian接口可用 om_1", "机器人答复 · Rian · 安卓群接口可用 om_2"]);
  await act(() => query('[data-ledger-action="notes-read"]')!.click());
  expect(update).toHaveBeenCalledExactlyOnceWith({
    action: "notes-read",
    noteIds: ["om_1", "om_2"],
  });
});
