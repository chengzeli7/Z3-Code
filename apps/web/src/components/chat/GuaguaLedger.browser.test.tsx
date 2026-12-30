import type { ManagerTodo } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import stylesheet from "~/index.css?inline";
import {
  FeishuNotes,
  LedgerAnswers,
  PromiseDetails,
  QuestionOptions,
  useLedgerStatus,
} from "./GuaguaLedger";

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

it("summarizes all builds before truncating facts and leaves closed PRs out of active work", async () => {
  const base = todo("asked");
  const closed = {
    kind: "pr" as const,
    ref: "repo#1",
    title: null,
    url: null,
    state: "closed",
    stale: true,
    observedAt: "2026-01-01T00:00:00Z",
  };
  const status = (states: string[], phase: "running" | "approval" | "waiting" = "running") => (
    <Status
      item={{
        ...base,
        ledger: {
          ...base.ledger,
          phase,
          promise: null,
          facts: [
            closed,
            ...states.map((state, i) => ({
              ...closed,
              kind: "build" as const,
              ref: "repo#" + (10 + i),
              state,
              stale: false,
            })),
          ],
        },
      }}
    />
  );
  await using app = await render(status(["failed", "success"]), { locale: "zh" });
  const text = () => app.container.querySelector("output")!.textContent?.replaceAll("\u00a0", " ");
  expect(text()?.split(" · 上次核对")[0]).toBe("正在执行 · 2 次打包 · 1 成功、1 失败");
  await app.rerender(status(["failed", "success", "running"]));
  expect(text()?.split(" · 上次核对")[0]).toBe("正在执行 · 3 次打包 · 1 进行中、1 成功、1 失败");
  await app.rerender(status(["unknown", "success", "success"]));
  expect(text()?.split(" · 上次核对")[0]).toBe("正在执行 · 3 次打包 · 2 成功、1 待查询");
  await app.rerender(status(["success"]));
  expect(text()?.split(" · 上次核对")[0]).toBe("正在执行 · 打包成功");
  await app.rerender(status([], "approval"));
  expect(text()).toBe("等待审批或答复 · 上次核对 --:--");
  await app.rerender(status([], "waiting"));
  expect(text()).toContain("PR #1 已关闭");
});

it("shows a wait reason after the check time only while waiting", async () => {
  const base = todo("asked");
  const waitFor = "Wait for tomorrow's delivery";
  const show = (phase: "running" | "waiting") => (
    <Status item={{ ...base, ledger: { ...base.ledger, phase, promise: null, waitFor } }} />
  );
  await using app = await render(show("waiting"), { locale: "zh" });
  const text = () => query("output")!.textContent?.replaceAll("\u00a0", " ");
  expect(text()).toBe("等待中 · 上次核对 --:-- · " + waitFor);
  await app.rerender(show("running"));
  expect(text()).toBe("正在执行 · 上次核对 --:--");
});

it("distinguishes long recommended answers in both themes and confirms only on a second press", async () => {
  const choice = "修格式、推送并重打 dev 包后话题 @刘亚龙";
  const base = todo("asked");
  const item: ManagerTodo = {
    ...base,
    group: "decision",
    ledger: {
      ...base.ledger,
      phase: "question",
      promise: null,
      question: {
        id: 7,
        text: "是否重打 dev 包？",
        options: ["先不改代码", choice],
        recommended: choice,
      },
    },
  };
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  using _theme = { [Symbol.dispose]: () => root.classList.toggle("dark", dark) };
  const update = vi.fn(async () => ({ status: "ok" }));
  await using app = await render(
    <div data-manager-chat="" style={{ width: 300 }}>
      <style>{stylesheet}</style>
      <div className="rounded-xl border border-border bg-card">
        <QuestionOptions todo={item} update={update} />
      </div>
    </div>,
    { locale: "zh" },
  );
  const [normal, recommended] = app.container.querySelectorAll("button");
  expect(recommended!.textContent).toBe("推荐" + choice);
  expect(recommended!.getAttribute("aria-label")).toBe(choice + "（推荐）");
  expect(getComputedStyle(recommended!.firstElementChild!).textWrapStyle).toBe("auto");
  for (const value of [true, false]) {
    root.classList.toggle("dark", value);
    const primary = getComputedStyle(recommended!);
    const secondary = getComputedStyle(normal!);
    expect(primary.backgroundColor).not.toEqual(secondary.backgroundColor);
    expect(primary.borderTopColor).not.toEqual(secondary.borderTopColor);
    expect(recommended!.scrollWidth).toBeLessThanOrEqual(recommended!.clientWidth);
    expect(recommended!.offsetWidth).toBe(normal!.offsetWidth);
  }
  recommended!.focus();
  await userEvent.keyboard("{Enter}");
  expect(recommended!.textContent).toBe("确认：" + choice);
  expect(recommended!.hasAttribute("aria-label")).toBe(false);
  await userEvent.keyboard("{Escape}");
  expect(recommended!.textContent).toBe("推荐" + choice);
  await act(() => recommended!.click());
  await act(() => normal!.focus());
  expect(recommended!.textContent).toBe("推荐" + choice);
  await act(() => recommended!.click());
  expect(update).not.toHaveBeenCalled();
  expect(recommended!.textContent).not.toContain("推荐");
  await act(() => recommended!.click());
  expect(update).toHaveBeenCalledExactlyOnceWith({
    action: "answer",
    id: item.id,
    revision: 4,
    questionId: 7,
    choice,
  });
});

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
    expect(query("output")!.textContent?.replaceAll("\u00a0", " ")).toBe(
      text + " · 上次核对 --:--",
    );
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

it("reads the consequences at 260px and guards stale, uncertain and native decisions", async () => {
  await page.viewport(320, 640);
  const update = vi.fn(async () => ({ status: "unavailable" }));
  const form = (id: number, scope: "standard" | "native" | "production", impact = "A delay") => (
    <div style={{ width: 260 }}>
      <style>{stylesheet}</style>
      <QuestionOptions
        update={update}
        todo={{
          ...todo("asked"),
          group: "decision",
          ledger: {
            ...todo("asked").ledger,
            phase: "question",
            promise: null,
            question: {
              id,
              text: "Run again?",
              options: ["Rebuild", "Wait"],
              recommended: "Rebuild",
              card: {
                scope,
                current: "Paused",
                impact,
                rationale: "Narrow scope",
                consequences: ["Build only A", "No changes"],
              },
            },
          },
        }}
      />
    </div>
  );
  await using app = await render(form(30, "standard"), { locale: "zh" });
  const group = () => app.container.querySelector<HTMLElement>("[role=group]")!;
  const first = () => group().querySelector("button")!;
  for (const t of ["Paused", "A delay", "Run again?", "Narrow scope", "Build only A", "No changes"])
    expect(group().textContent).toContain(t);
  expect(group().scrollWidth).toBeLessThanOrEqual(group().clientWidth);
  expect(document.getElementById(first().getAttribute("aria-describedby")!)?.textContent).toBe(
    "Build only A",
  );
  first().focus();
  await userEvent.keyboard("{Enter}");
  await app.rerender(form(31, "standard"));
  await act(() => first().click());
  expect(update).not.toHaveBeenCalled();
  await act(() => first().click());
  expect(update).toHaveBeenCalledTimes(1);
  expect(group().querySelector("[role=status]")?.textContent).toContain("未知");
  expect(first().disabled).toBe(true);
  await app.rerender(form(32, "production", ""));
  expect(first().disabled).toBe(true);
  await app.rerender(form(33, "native"));
  expect(group().querySelector("button")).toBeNull();
  await app.rerender(form(34, "standard"));
  update.mockResolvedValue({ status: "blocked" });
  await act(() => first().click());
  await act(() => first().click());
  expect(group().querySelector("[role=status]")?.textContent).toContain("未被接受");
});

it("waits for a successful ledger snapshot after the reply before reopening an unanswered decision", async () => {
  const item: ManagerTodo = {
    ...todo("asked"),
    group: "decision",
    ledger: {
      ...todo("asked").ledger,
      promise: null,
      phase: "question",
      question: { id: 30, text: "Run?", options: ["Run", "Wait"], recommended: "Run" },
    },
  };
  const reply = Promise.withResolvers<{ status: string }>();
  const update = vi.fn(() => reply.promise);
  const form = (updatedAt: number) => (
    <LedgerAnswers items={[item]} updatedAt={updatedAt} refresh={vi.fn()}>
      <QuestionOptions todo={item} update={update} />
    </LedgerAnswers>
  );
  await using app = await render(form(100), { locale: "zh" });
  const choice = () =>
    app.container.querySelector<HTMLButtonElement>("[data-ledger-action=answer]")!;
  await act(() => choice().click());
  await act(() => choice().click());
  expect(update).toHaveBeenCalledTimes(1);
  await app.rerender(form(200));
  expect(choice().disabled).toBe(true);
  await act(() => reply.resolve({ status: "unavailable" }));
  expect(choice().disabled).toBe(true);
  // A cached frame or a failed refresh cannot prove the question is still open.
  await app.rerender(form(0));
  await app.rerender(form(200));
  expect(choice().disabled).toBe(true);
  await app.rerender(form(201));
  expect(choice().disabled).toBe(false);
  await act(() => choice().click());
  expect(update).toHaveBeenCalledTimes(1);
});

it("keeps Last checked visible for verified, stale and unverified ledger states at 260px", async () => {
  const base = todo("asked");
  const now = new Date(2026, 0, 1, 7, 8, 0, 0);
  const fact = {
    kind: "thread" as const,
    ref: "work",
    state: "running",
    title: null,
    url: null,
    stale: false,
    observedAt: now.toISOString(),
  };
  const show = (phase: "running" | "unknown" | "dispatch", facts: (typeof fact)[]) => (
    <div style={{ width: 260 }}>
      <Status item={{ ...base, ledger: { ...base.ledger, phase, promise: null, facts } }} />
    </div>
  );
  await using app = await render(show("unknown", []), { locale: "zh" });
  const text = () => app.container.querySelector("output")!.textContent?.replaceAll("\u00a0", " ");
  expect(text()).toBe("状态未核对 · 上次核对 --:--");
  await app.rerender(show("dispatch", []));
  expect(text()).toBe("状态未核对 · 上次核对 --:--");
  await app.rerender(show("running", [fact]));
  expect(text()).toMatch(/^正在执行 · 上次核对 .*07:08$/);
  await app.rerender(
    show("running", [
      { ...fact, observedAt: new Date(now.getTime() + 60_000).toISOString() },
      { ...fact, stale: true },
    ]),
  );
  expect(text()).toMatch(/^正在执行 · 数据已过期 · 上次核对 .*07:08$/);
  const box = app.container.querySelector("div")!;
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
  await app.rerender(show("unknown", [{ ...fact, state: "unknown", stale: true }]));
  expect(text()).toBe("状态未核对 · 上次核对 --:--");
});
