# Z3 Code Design System (Operate Mode)

Z3 Code is a personal fork of T3 Code: a fast, remote-ready, multi-surface GUI (Web, Desktop/Electron, Mobile/React Native) for driving coding agents.

## Surface Mode & Visual Ethos

- **Mode**: **Operate** — precision, clarity, low visual noise, high information density without clutter.
- **Restraint over decoration**: No generic SaaS marketing cards, no gratuitous gradients, no eyebrow kickers above headings, no continuously repainting GPU animations (high-refresh displays).
- **One signature move per surface**: Subtle state hierarchy and crisp semantic controls; controls should feel obvious and immediately actionable.

## Core Rules (Enforced by Repo Lint & Architecture)

1. **Primitives own their look** (`apps/web/src/components/ui`, `apps/mobile/src/components/ui`): Pick an existing `variant`/`size` rather than restyling primitives via `className` (`shadcn/no-restyle`). Layout classes belong on the parent.
2. **Compose existing slots**: Composer notices/banners use `ComposerBanner` + `ComposerBannerStack` on Web/Desktop and `Notice` on Mobile. Do not invent duplicate banner boxes.
3. **Semantic theme tokens only**: Use theme tokens (`--background`, `--foreground`, `--muted`, `--card`, `--accent`, `--border`, `--warning`, `--destructive`, `--info`) and `@variant dark` / `@variant light` (never `.dark` selectors or hardcoded light/dark colors).
4. **Multi-surface parity**: Any user-visible capability considers Web/Desktop AND Mobile, plus Command Palette / keybindings where appropriate, and goes through `gt-react` / `gt-react-native` i18n (`vp run i18n:generate`).
5. **Visual verification**: For non-trivial UI/interaction work, research 2–3 category benchmarks (e.g., Codex, Claude Code, Antigravity, Linear) and preview concrete options before writing production code.

## Model Routing for UI Work

- Visual design, layout, interaction polish, and UI critique are owned by **Gemini** (`antigravity` / `gemini-4-neon`) or **Claude** (`claudeAgent` / `claude-opus-5-5` or `claude-sonnet-5-5`) with the `impeccable` skill.
- When running under **Codex / GPT**, delegate visual/aesthetic design, interactive prototypes, and UI polish to Gemini or Claude via `delegate_task` rather than authoring visual aesthetics directly.
