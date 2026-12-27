import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { app } from "electron";
import { beforeEach, vi } from "vite-plus/test";

const { getSystemLocaleMock, getUserDefaultMock } = vi.hoisted(() => ({
  getSystemLocaleMock: vi.fn(() => "en-GB"),
  getUserDefaultMock: vi.fn((_key: string) => false),
}));

vi.mock("electron", () => ({
  app: {
    getSystemLocale: getSystemLocaleMock,
    setName: vi.fn(),
    userAgentFallback: "",
  },
  systemPreferences: {
    getUserDefault: getUserDefaultMock,
  },
}));

import * as ElectronApp from "./ElectronApp.ts";

describe("ElectronApp", () => {
  beforeEach(() => {
    getSystemLocaleMock.mockReset();
    getUserDefaultMock.mockReset();
  });

  it.effect("keeps the native identity and replaces only the release UA token", () =>
    Effect.gen(function* () {
      app.userAgentFallback = "TestZ3CodeBeta/1 Z3CodeBeta/0.1.17 Chrome/152 Electron/44";
      yield* ElectronApp.make.setName("Z3 Code Beta");
      assert.deepEqual(vi.mocked(app.setName).mock.calls, [["Z3 Code Beta"]]);
      assert.equal(app.userAgentFallback, "TestZ3CodeBeta/1 Z3Code/0.1.17 Chrome/152 Electron/44");
      app.userAgentFallback = "Chrome/152";
      yield* ElectronApp.make.setName("Z3 Code Beta");
      assert.equal(app.userAgentFallback, "Chrome/152");
    }),
  );

  it("keeps the macOS region override and hour cycle in the locale tag", () => {
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_GB"), "en-GB");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-US@rg=nlzzzz", "h12"), "en-NL-u-hc-h12");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en_US@rg=nlzzzz"), "en-NL");
    assert.strictEqual(ElectronApp.toSystemLocaleTag("en-GB", "h23"), "en-GB-u-hc-h23");
  });
});
