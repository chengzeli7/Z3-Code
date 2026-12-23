import { describe, expect, it } from "vite-plus/test";
import { replyExpression } from "./guaguaExpressions";

describe("manager reply expressions", () => {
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
