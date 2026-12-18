import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import type {
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import {
  DEFAULT_TEXT_GENERATION_REASONING_EFFORT,
  isProviderAvailable,
  isProviderTextGenerationCapable,
  resolveProjectProviderInstanceEnabled,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { codexModelFamily } from "@t3tools/shared/model";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { fallbackTextGenerationModelSelection } from "@t3tools/shared/serverSettings";
import * as ServerSettings from "../serverSettings.ts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { TextGenerationError } from "@t3tools/contracts";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as ThreadTitleLinks from "./ThreadTitleLinks.ts";
import * as TextGenerators from "./TextGenerators.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";

export type {
  BranchNameGenerationInput,
  BranchNameGenerationResult,
  CommitMessageGenerationInput,
  CommitMessageGenerationResult,
  PrContentGenerationInput,
  PrContentGenerationResult,
  ReviewGuideGenerationInput,
  ReviewGuideGenerationResult,
  ThreadTitleGenerationInput,
  ThreadTitleGenerationResult,
  TranscriptionPostProcessingInput,
  TranscriptionPostProcessingResult,
} from "@t3tools/provider-core/server/textGeneration";

export class TextGeneration extends Context.Service<TextGeneration, ProviderTextGeneration>()(
  "t3/textGeneration/TextGeneration",
) {}

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generatePromptSuggestion"
  | "generateThreadTitle"
  | "generateReviewGuide"
  | "generateTranscriptionPostProcessing";

const PROMPT_SUGGESTION_CODEX_PREFERRED_MODELS = [
  "gpt-6.2-sol",
  "gpt-6.1-terra",
  "gpt-6-luna",
] as const;
const PROMPT_SUGGESTION_CODEX_FAST_MODEL_FAMILY = "gpt-6.2-sol";
const PROMPT_SUGGESTION_CODEX_FAST_SERVICE_TIER = "ultrafast";
const CODEX_ASTRA_MODEL_FAMILY = "gpt-6.3-astra";

function resolvePromptSuggestionCodexModel(provider: ServerProvider | undefined): string | null {
  if (provider === undefined || provider.models.length === 0) {
    return PROMPT_SUGGESTION_CODEX_PREFERRED_MODELS[0];
  }
  const usable = provider.models.filter((candidate) => candidate.supportsTextGeneration !== false);
  if (usable.length === 0) return null;
  for (const preferred of PROMPT_SUGGESTION_CODEX_PREFERRED_MODELS) {
    const exact = usable.find((candidate) => candidate.slug === preferred);
    if (exact !== undefined) return exact.slug;
    const byFamily = usable.find((candidate) => codexModelFamily(candidate.slug) === preferred);
    if (byFamily !== undefined) return byFamily.slug;
  }
  return (
    usable.find((candidate) => !candidate.isCustom && candidate.isDefault)?.slug ??
    usable.find((candidate) => !candidate.isCustom && !candidate.isLegacy)?.slug ??
    usable.find((candidate) => !candidate.isCustom)?.slug ??
    usable[0]?.slug ??
    null
  );
}

function buildPromptSuggestionCodexSelections(
  instanceId: ProviderInstanceId,
  model: string,
): {
  readonly primary: ModelSelection;
  readonly fallback?: ModelSelection;
} {
  const standardSelection: ModelSelection = {
    instanceId,
    model,
    options: [{ id: "reasoningEffort", value: DEFAULT_TEXT_GENERATION_REASONING_EFFORT }],
  };
  const family = codexModelFamily(model);
  // Hard red line: gpt-6.3-astra must never use an accelerated service tier.
  if (family === CODEX_ASTRA_MODEL_FAMILY || family !== PROMPT_SUGGESTION_CODEX_FAST_MODEL_FAMILY) {
    return { primary: standardSelection };
  }
  return {
    primary: {
      instanceId,
      model,
      options: [
        { id: "reasoningEffort", value: DEFAULT_TEXT_GENERATION_REASONING_EFFORT },
        { id: "serviceTier", value: PROMPT_SUGGESTION_CODEX_FAST_SERVICE_TIER },
      ],
    },
    fallback: standardSelection,
  };
}

const resolveInstance = (
  registry: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  operation: TextGenerationOp,
  instanceId: ProviderInstanceId,
): Effect.Effect<ProviderInstance["textGeneration"], TextGenerationError> =>
  registry.getInstance(instanceId).pipe(
    Effect.flatMap((instance) =>
      instance
        ? Effect.succeed(instance.textGeneration)
        : Effect.fail(
            new TextGenerationError({
              operation,
              detail: `No provider instance registered for id '${instanceId}'.`,
            }),
          ),
    ),
  );

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const installationGate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const generate = Effect.fn("TextGeneration.generate")(function* <A>(
    operation: TextGenerationOp,
    selection: ModelSelection,
    projectId: ProjectId | null | undefined,
    invoke: (
      service: ProviderTextGeneration,
      modelSelection: ModelSelection,
    ) => Effect.Effect<A, TextGenerationError>,
  ) {
    const textGenerator = yield* textGenerators.runner(selection.instanceId);
    const rejectedId = selection.instanceId;
    if (textGenerator !== undefined && operation !== "generateReviewGuide") {
      return yield* invoke(
        TextGenerationOperations.fromRunner("TextGenerator", textGenerator),
        selection,
      );
    }
    const instances = yield* registry.listInstances;
    const snapshots = yield* Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot);
    const investigates = (instanceId: string) =>
      instances.some(
        (instance) => instance.instanceId === instanceId && instance.investigatesCheckout === true,
      );
    const supportsPromptSuggestion = (instanceId: string) =>
      instances.some(
        (instance) =>
          instance.instanceId === instanceId &&
          instance.textGeneration.generatePromptSuggestion !== undefined,
      );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
    const selectedDisabled = selected?.enabled === false;
    // A review guide reaches a text generator or non-investigating agent only through a fallback.
    const cannotInvestigate =
      operation === "generateReviewGuide" &&
      (textGenerator !== undefined ||
        (selected !== undefined && !investigates(selected.instanceId)));
    // Only a failed probe counts: a pending one is also not installed yet.
    const unusable =
      cannotInvestigate ||
      selectedDisabled ||
      (selected?.enabled === true &&
        (!isProviderTextGenerationCapable(selected) ||
          selected.models.find((model) => model.slug === selection.model)
            ?.supportsTextGeneration === false ||
          (selected.status === "error" &&
            (!selected.installed || selected.auth.status === "unauthenticated"))));
    if (unusable || exhaustedUsageWindow(selected, now, selection.model)) {
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Could not read fallback model settings.",
              cause,
            }),
        ),
      );
      const rejected = selection;
      const fallbackWhere = (sameInstance: boolean) =>
        fallbackTextGenerationModelSelection(
          settings.providerInstances,
          (instanceId, driver, model) => {
            const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
            if (
              !(sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) ||
              provider?.enabled !== true ||
              !resolveProjectProviderInstanceEnabled(settings, projectId ?? null, instanceId) ||
              !provider.installed ||
              provider.auth.status === "unauthenticated" ||
              provider.status === "error" ||
              !isProviderAvailable(provider) ||
              !isProviderTextGenerationCapable(provider) ||
              (operation === "generateReviewGuide" && !investigates(instanceId)) ||
              (operation === "generatePromptSuggestion" && !supportsPromptSuggestion(instanceId))
            ) {
              return false;
            }
            if (operation === "generatePromptSuggestion" && driver === "codex") {
              const codexModel = resolvePromptSuggestionCodexModel(provider);
              return codexModel !== null && !exhaustedUsageWindow(provider, now, codexModel);
            }
            return (
              provider.models.find((candidate) => candidate.slug === model)
                ?.supportsTextGeneration !== false && !exhaustedUsageWindow(provider, now, model)
            );
          },
          operation === "generatePromptSuggestion"
            ? undefined
            : { defaultModelSelection: settings.defaultModelSelection },
        );
      // Another instance first; the rejected instance's other models only when none qualifies.
      selection = fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
    }
    if (cannotInvestigate && selection.instanceId === rejectedId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "Review guides need a coding agent that can read the checkout. None is ready. Pick Codex or Claude as the review guide model in Settings → Source control & issues.",
      });
    }
    if (selectedDisabled && selection.instanceId === selected.instanceId) {
      return yield* new TextGenerationError({
        operation,
        detail:
          "No text generation provider is available. Enable a provider that can generate text in Settings → Providers.",
      });
    }
    const targetProvider = snapshots.find(
      (provider) => provider.instanceId === selection.instanceId,
    );
    const targetDriver =
      targetProvider?.driver ??
      instances.find((instance) => instance.instanceId === selection.instanceId)?.driverKind;
    let fallbackSelection: ModelSelection | undefined;
    if (operation === "generatePromptSuggestion" && targetDriver === "codex") {
      const codexModel =
        resolvePromptSuggestionCodexModel(targetProvider) ??
        PROMPT_SUGGESTION_CODEX_PREFERRED_MODELS[0];
      const codexSelections = buildPromptSuggestionCodexSelections(
        selection.instanceId,
        codexModel,
      );
      selection = codexSelections.primary;
      fallbackSelection = codexSelections.fallback;
    }
    return yield* installationGate.execute(
      selection.instanceId,
      resolveInstance(registry, operation, selection.instanceId).pipe(
        Effect.flatMap((service) =>
          fallbackSelection === undefined
            ? invoke(service, selection)
            : invoke(service, selection).pipe(
                Effect.catch((cause) =>
                  Effect.logDebug(
                    "Prompt suggestion accelerated service tier failed; retrying with standard tier",
                    {
                      instanceId: selection.instanceId,
                      model: selection.model,
                      cause,
                    },
                  ).pipe(Effect.andThen(invoke(service, fallbackSelection))),
                ),
              ),
        ),
      ),
    );
  });
  return TextGeneration.of({
    generatePromptSuggestion: Effect.fn("TextGeneration.generatePromptSuggestion")(
      function* (input) {
        const invokePromptSuggestion = (
          service: ProviderTextGeneration,
          modelSelection: ModelSelection,
        ) => service.generatePromptSuggestion?.({ ...input, modelSelection }) ?? Effect.succeed("");

        const dedicatedSelections = yield* serverSettings.getSettings.pipe(
          Effect.map((settings) => {
            const rawCandidates = [
              ...(settings.promptSuggestionModelSelection !== null
                ? [settings.promptSuggestionModelSelection]
                : []),
              ...settings.promptSuggestionFallbackModelSelections,
            ];
            const uniqueCandidates: Array<ModelSelection> = [];
            for (const candidate of rawCandidates) {
              const generator = textGeneratorForSelection(settings, candidate.instanceId);
              if (generator !== undefined && !generator.enabled) continue;
              if (uniqueCandidates.some((existing) => Equal.equals(existing, candidate))) continue;
              uniqueCandidates.push(candidate);
            }
            return uniqueCandidates;
          }),
          Effect.orElseSucceed((): ReadonlyArray<ModelSelection> => []),
        );

        let triedInputSelection = false;
        let lastDedicatedError: TextGenerationError | undefined;
        for (const candidate of dedicatedSelections) {
          if (Equal.equals(candidate, input.modelSelection)) {
            triedInputSelection = true;
          }
          const attempt = yield* generate(
            "generatePromptSuggestion",
            candidate,
            input.projectId,
            invokePromptSuggestion,
          ).pipe(
            Effect.map((result) => ({ ok: true as const, result })),
            Effect.catch((cause) =>
              Effect.logDebug("Dedicated prompt suggestion model failed; trying next fallback", {
                instanceId: candidate.instanceId,
                model: candidate.model,
                cause,
              }).pipe(Effect.as({ ok: false as const, cause })),
            ),
          );
          if (attempt.ok) {
            return attempt.result;
          }
          lastDedicatedError = attempt.cause;
        }

        if (triedInputSelection && lastDedicatedError !== undefined) {
          return yield* lastDedicatedError;
        }

        return yield* generate(
          "generatePromptSuggestion",
          input.modelSelection,
          input.projectId,
          invokePromptSuggestion,
        );
      },
    ),
    generateCommitMessage: Effect.fn("TextGeneration.generateCommitMessage")(function (input) {
      return generate(
        "generateCommitMessage",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateCommitMessage({ ...input, modelSelection }),
      );
    }),
    generatePrContent: Effect.fn("TextGeneration.generatePrContent")(function (input) {
      return generate(
        "generatePrContent",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generatePrContent({ ...input, modelSelection }),
      );
    }),
    generateBranchName: Effect.fn("TextGeneration.generateBranchName")(function (input) {
      return generate(
        "generateBranchName",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateBranchName({ ...input, modelSelection }),
      );
    }),
    generateReviewGuide: Effect.fn("TextGeneration.generateReviewGuide")(function (input) {
      return generate(
        "generateReviewGuide",
        input.modelSelection,
        input.projectId,
        (service, modelSelection) => service.generateReviewGuide({ ...input, modelSelection }),
      );
    }),
    generateTranscriptionPostProcessing: Effect.fn(
      "TextGeneration.generateTranscriptionPostProcessing",
    )(function (input) {
      return generate(
        "generateTranscriptionPostProcessing",
        input.modelSelection,
        null,
        (service, modelSelection) =>
          service.generateTranscriptionPostProcessing({ ...input, modelSelection }),
      );
    }),
    generateThreadTitle: Effect.fn("TextGeneration.generateThreadTitle")(function (input) {
      return generate(
        "generateThreadTitle",
        input.modelSelection,
        input.projectId,
        (textGeneration, modelSelection) =>
          Effect.gen(function* () {
            const linkedContext =
              input.linkedContext ??
              (yield* ThreadTitleLinks.resolveThreadTitleLinks(input).pipe(
                Effect.provideService(
                  SourceControlProviderRegistry.SourceControlProviderRegistry,
                  sourceControl,
                ),
              ));
            return yield* textGeneration.generateThreadTitle({
              ...input,
              linkedContext,
              modelSelection,
            });
          }),
      );
    }),
  });
});

export const layer = Layer.effect(TextGeneration, make).pipe(
  Layer.provideMerge(TextGenerators.layer),
);
