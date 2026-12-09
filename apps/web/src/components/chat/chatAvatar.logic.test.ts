import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  TIMELINE_AVATAR_MIN_LEFT_GUTTER_PX,
  TIMELINE_AVATAR_MIN_RIGHT_GUTTER_PX,
  __resetAvatarObjectUrlCacheForTests,
  displayAvatarInitials,
  estimateDataUrlBytes,
  normalizeAvatarInitialsInput,
  resolveModelAvatarBrand,
  resolveTimelineAvatarGutterVisible,
  resolveUserAvatarImageSrc,
} from "./chatAvatar.logic";

describe("resolveModelAvatarBrand", () => {
  it("maps OpenAI, GPT, Codex, and o-series models to openai", () => {
    expect(
      resolveModelAvatarBrand({
        model: "gpt-6.2-sol",
        driverKind: ProviderDriverKind.make("codex"),
      }),
    ).toBe("openai");
    expect(resolveModelAvatarBrand({ model: "gpt-5-codex" })).toBe("openai");
    expect(
      resolveModelAvatarBrand({
        model: "openai/gpt-5",
        driverKind: ProviderDriverKind.make("opencode"),
      }),
    ).toBe("openai");
    expect(resolveModelAvatarBrand({ model: "o3-mini" })).toBe("openai");
    expect(resolveModelAvatarBrand({ model: "o4-mini" })).toBe("openai");
    expect(resolveModelAvatarBrand({ model: "o1" })).toBe("openai");
    expect(
      resolveModelAvatarBrand({ model: "5.4", driverKind: ProviderDriverKind.make("codex") }),
    ).toBe("openai");
  });

  it("maps Claude models to claude even when routed through Antigravity or OpenRouter", () => {
    expect(
      resolveModelAvatarBrand({
        model: "claude-sonnet-5-5",
        driverKind: ProviderDriverKind.make("antigravity"),
      }),
    ).toBe("claude");
    expect(
      resolveModelAvatarBrand({
        model: "anthropic/claude-opus-4-6",
        driverKind: ProviderDriverKind.make("openrouter"),
      }),
    ).toBe("claude");
    expect(
      resolveModelAvatarBrand({
        model: "opus-4.6-thinking",
        driverKind: ProviderDriverKind.make("antigravity"),
      }),
    ).toBe("claude");
    expect(
      resolveModelAvatarBrand({
        model: "default",
        driverKind: ProviderDriverKind.make("claudeAgent"),
      }),
    ).toBe("claude");
  });

  it("maps Gemini and Antigravity default models to gemini", () => {
    expect(
      resolveModelAvatarBrand({
        model: "gemini-4-neon",
        driverKind: ProviderDriverKind.make("antigravity"),
      }),
    ).toBe("gemini");
    expect(
      resolveModelAvatarBrand({
        model: "antigravity-default",
        driverKind: ProviderDriverKind.make("antigravity"),
      }),
    ).toBe("gemini");
    expect(
      resolveModelAvatarBrand({
        model: "google/gemini-2.5-pro",
        driverKind: ProviderDriverKind.make("openrouter"),
      }),
    ).toBe("gemini");
  });

  it("returns null for non-bundled brands so callers fall back to ProviderInstanceIcon", () => {
    expect(
      resolveModelAvatarBrand({
        model: "deepseek/deepseek-r1",
        driverKind: ProviderDriverKind.make("openrouter"),
      }),
    ).toBeNull();
    expect(
      resolveModelAvatarBrand({
        model: "grok-4",
        driverKind: ProviderDriverKind.make("grok"),
      }),
    ).toBeNull();
    expect(
      resolveModelAvatarBrand({
        model: "composer-1",
        driverKind: ProviderDriverKind.make("cursor"),
      }),
    ).toBeNull();
  });
});

describe("avatar initials helpers", () => {
  it("caps input at two grapheme clusters", () => {
    expect(normalizeAvatarInitialsInput("CZ123")).toBe("CZ");
    expect(normalizeAvatarInitialsInput("程泽你好")).toBe("程泽");
    expect(displayAvatarInitials(" 泽 ")).toBe("泽");
    expect(displayAvatarInitials("   ")).toBe("");
  });
});

describe("resolveTimelineAvatarGutterVisible", () => {
  it("shows avatars only when both side gutters clear the avatar and minimap", () => {
    expect(
      resolveTimelineAvatarGutterVisible(
        TIMELINE_AVATAR_MIN_LEFT_GUTTER_PX,
        TIMELINE_AVATAR_MIN_RIGHT_GUTTER_PX,
      ),
    ).toBe(true);
    expect(
      resolveTimelineAvatarGutterVisible(
        TIMELINE_AVATAR_MIN_LEFT_GUTTER_PX - 1,
        TIMELINE_AVATAR_MIN_RIGHT_GUTTER_PX,
      ),
    ).toBe(false);
    expect(
      resolveTimelineAvatarGutterVisible(
        TIMELINE_AVATAR_MIN_LEFT_GUTTER_PX,
        TIMELINE_AVATAR_MIN_RIGHT_GUTTER_PX - 1,
      ),
    ).toBe(false);
    expect(resolveTimelineAvatarGutterVisible(Number.NaN, 100)).toBe(false);
  });
});

describe("estimateDataUrlBytes", () => {
  it("computes decoded base64 payload size", () => {
    expect(estimateDataUrlBytes("data:image/webp;base64,AAAA")).toBe(3);
    expect(estimateDataUrlBytes("data:image/webp;base64,AA==")).toBe(1);
    expect(estimateDataUrlBytes("invalid")).toBe(0);
  });
});

describe("resolveUserAvatarImageSrc", () => {
  it("reuses one Blob ObjectURL for identical data URLs and revokes on change", () => {
    __resetAvatarObjectUrlCacheForTests();
    const first = resolveUserAvatarImageSrc("data:image/webp;base64,AAAA");
    const repeat = resolveUserAvatarImageSrc("data:image/webp;base64,AAAA");
    expect(first).toBeTruthy();
    expect(repeat).toBe(first);

    const second = resolveUserAvatarImageSrc("data:image/webp;base64,BBBB");
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);

    expect(resolveUserAvatarImageSrc(null)).toBeNull();
    __resetAvatarObjectUrlCacheForTests();
  });
});
