import { describe, expect, it } from "vite-plus/test";
import { replyExpression } from "./guaguaExpressions";

describe("manager reply expressions", () => {
  it.each([
    [
      "wink",
      [
        "报喜啦",
        "PR 已经合并了",
        "合并",
        "这波搞定",
        "通过",
        "这下稳了",
        "服务恢复了",
        "刚才挂了，现在恢复了",
      ],
    ],
    [
      "blush",
      [
        "这锅我背",
        "这次我认锅",
        "还有个卡点",
        "CI 挂了",
        "跑失败了",
        "这里报错",
        "发布被阻塞",
        "检查没通过",
        "还没搞定",
      ],
    ],
    ["arms", ["先别合并", "已拦截", "先暂停一下", "这步高危", "注意风险", "撤", "咱们先撤回"]],
    [
      "headphones",
      [
        "可以通过设置打开",
        "通过这个方法",
        "我准备合并",
        "合并请求的标题",
        "没有报错",
        "没有失败",
        "请解释撤销按钮",
        "如果测试失败怎么办？",
      ],
    ],
  ] as const)("recognizes conversational %s cues beyond the greeting", (expected, examples) => {
    for (const example of examples) {
      expect(replyExpression("承泽，刚核对完。\n**" + example + "**"), example).toBe(expected);
    }
  });

  it("keeps ordinary replies neutral and distinguishes explicit outcomes", () => {
    expect(replyExpression("Hello", "completed")).toBe("headphones");
    expect(replyExpression("**验收通过**")).toBe("wink");
    expect(replyExpression("测试未通过")).toBe("blush");
    expect(replyExpression("已拦截高危操作")).toBe("arms");
    expect(replyExpression("警告：请检查")).toBe("arms");
  });
  it("prioritizes run status over words in a partial answer", () => {
    expect(replyExpression("Done", "running")).toBe("coffee");
    expect(replyExpression("Done", "waiting")).toBe("blush");
    expect(replyExpression("Done", "failed")).toBe("blush");
    expect(replyExpression("Done", "cancelled")).toBe("arms");
    expect(replyExpression("Done", "rolled_back")).toBe("arms");
  });
});
