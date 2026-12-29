import { createTitleResolver, type SmartLink } from "@t3tools/shared/smartLinks";
import * as Effect from "effect/Effect";
import {
  BookOpenIcon,
  FileTextIcon,
  PresentationIcon,
  SheetIcon,
  TablePropertiesIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { runPrimaryHttp } from "~/lib/runtime";

export const resolveTitle = createTitleResolver(async ({ key }) => {
  const result = await runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) => client.metadata.smartLink({ headers: {}, payload: { url: key } })),
      Effect.timeout("5 seconds"),
    ),
  );
  return result.title;
});

const icons = {
  docx: FileTextIcon,
  wiki: BookOpenIcon,
  slides: PresentationIcon,
  sheets: SheetIcon,
  base: TablePropertiesIcon,
};

export function SmartLinkLabel({ kind, title }: { kind: SmartLink["kind"]; title: string }) {
  const Icon = icons[kind];
  return (
    <span className="text-info-foreground [overflow-wrap:anywhere]" data-smart-link={kind}>
      <Icon aria-hidden className="me-1 inline-block size-[1em] align-[-0.125em]" />
      {title}
    </span>
  );
}

const titleAtom = Atom.family((key: string) => Atom.make(Effect.promise(() => resolveTitle(key))));

export function SmartLinkContent({ link, url }: { link: SmartLink; url: string }) {
  const title = AsyncResult.getOrElse(useAtomValue(titleAtom(link.key)), () => null);
  return title ? <SmartLinkLabel kind={link.kind} title={title} /> : <>{url}</>;
}
