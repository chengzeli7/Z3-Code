import * as Schema from "effect/Schema";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import { parseSmartLink, type SmartLink } from "@t3tools/shared/smartLinks";
import { ProcessRunner } from "./processRunner.ts";

const titled = Schema.Struct({ title: Schema.String });
const decodeMetadata = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ok: Schema.Literal(true),
      data: Schema.Struct({
        node: Schema.optionalKey(titled),
        metas: Schema.optionalKey(Schema.Array(titled)),
      }),
    }),
  ),
);

const documentTypes = { docx: "docx", base: "bitable", sheets: "sheet", slides: "slides" };

export function metadataArgs({ kind, token }: SmartLink) {
  const args =
    kind === "wiki"
      ? ["wiki", "spaces", "get_node", "--token", token]
      : [
          "drive",
          "metas",
          "batch_query",
          "--data",
          JSON.stringify({
            request_docs: [{ doc_token: token, doc_type: documentTypes[kind] }],
          }),
        ];
  return [...args, "--as", "user", "--format", "json"];
}

export const makeSmartLinks = Effect.fn("SmartLinks.make")(function* () {
  const runner = yield* ProcessRunner;
  const slots = yield* Semaphore.make(4);
  const titles = yield* Cache.makeWith(
    (key: string) => {
      const link = parseSmartLink(key);
      if (!link) return Effect.succeed(null);
      return runner
        .run({
          command: "lark-cli",
          args: metadataArgs(link),
          timeout: "4 seconds",
          maxOutputBytes: 128 * 1024,
        })
        .pipe(
          slots.withPermits(1),
          Effect.timeout("4500 millis"),
          Effect.flatMap(({ code, stdout }) =>
            code === 0 ? decodeMetadata(stdout) : Effect.succeed(null),
          ),
          Effect.map((result) => {
            const title =
              link.kind === "wiki" ? result?.data.node?.title : result?.data.metas?.[0]?.title;
            return title?.trim().slice(0, 512) || null;
          }),
          Effect.orElseSucceed(() => null),
        );
    },
    {
      capacity: 512,
      timeToLive: (exit) => (Exit.isSuccess(exit) && exit.value ? "5 minutes" : "15 seconds"),
    },
  );
  return (url: string) => {
    const link = parseSmartLink(url);
    return link ? Cache.get(titles, link.key) : Effect.succeed(null);
  };
});
