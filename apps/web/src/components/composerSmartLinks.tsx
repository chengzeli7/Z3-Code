import { feishuPrefix, parseSmartLink, type SmartLink } from "@t3tools/shared/smartLinks";
import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { createRoot } from "react-dom/client";
import { resolveTitle, SmartLinkLabel } from "./SmartLink";

type Match = SmartLink & { from: number; to: number; url: string };
const key = new PluginKey<Match[]>("composer-smart-links");

function findLinks(doc: Node) {
  const links: Match[] = [];
  doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (!node.text?.includes(feishuPrefix) || node.marks.some((mark) => mark.type.spec.code))
      return;
    for (const match of node.text.matchAll(
      /(?<![\w:/=])https:\/\/kaonai\.feishu\.cn\/[^\s<>"'`，。！？；、（）【】]+/gu,
    )) {
      const url = match[0].replace(/[.,!;:)\]}]+$/u, "");
      const link = parseSmartLink(url);
      const from = pos + match.index;
      if (link) links.push({ ...link, from, to: from + url.length, url });
    }
  });
  return links;
}

// Only decorate text. Clipboard, draft history and submission see the original URL.
export const ComposerSmartLinks = Extension.create({
  name: "composerSmartLinks",
  priority: 110,
  addProseMirrorPlugins() {
    const titles = new Map<string, string | null>();
    const roots = new WeakMap<HTMLElement, ReturnType<typeof createRoot>>();
    return [
      new Plugin<Match[]>({
        key,
        state: {
          init: (_, state) => findLinks(state.doc),
          apply: (tr, links) => (tr.docChanged ? findLinks(tr.doc) : links),
        },
        view(view) {
          function refresh() {
            const links = key.getState(view.state) ?? [];
            for (const url of titles.keys()) {
              if (!links.some((link) => link.url === url)) titles.delete(url);
            }
            for (const { url } of links) {
              if (titles.has(url)) continue;
              titles.set(url, null);
              void resolveTitle(url).then((title) => {
                if (!title || view.isDestroyed || !titles.has(url)) return;
                titles.set(url, title);
                view.dispatch(view.state.tr.setMeta(key, true).setMeta("addToHistory", false));
              });
            }
          }
          refresh();
          return {
            update(_, prev) {
              if (prev.doc !== view.state.doc) refresh();
            },
          };
        },
        props: {
          decorations(state) {
            const items: Decoration[] = [];
            for (const { from, to, url, kind } of key.getState(state) ?? []) {
              const title = titles.get(url);
              if (!title) continue;
              items.push(Decoration.inline(from, to, { style: "display:none" }));
              items.push(
                Decoration.widget(
                  from,
                  (view) => {
                    const el = view.dom.ownerDocument.createElement("span");
                    el.title = url;
                    el.className = "cursor-pointer";
                    el.onmousedown = (event) => event.preventDefault();
                    el.onclick = () => {
                      titles.set(url, null);
                      view.dispatch(
                        view.state.tr.setMeta(key, true).setMeta("addToHistory", false),
                      );
                      view.focus();
                    };
                    const root = createRoot(el);
                    roots.set(el, root);
                    root.render(<SmartLinkLabel kind={kind} title={title} />);
                    return el;
                  },
                  {
                    key: url,
                    side: 1,
                    stopEvent: () => true,
                    destroy: (el) => {
                      const root = roots.get(el as HTMLElement);
                      if (root) queueMicrotask(() => root.unmount());
                    },
                  },
                ),
              );
            }
            return DecorationSet.create(state.doc, items);
          },
          handleKeyDown(view, event) {
            if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return false;
            const { selection, doc, tr } = view.state;
            const back = event.key === "Backspace" || event.key === "ArrowLeft";
            if (!back && event.key !== "Delete" && event.key !== "ArrowRight") return false;
            const remove = event.key === "Backspace" || event.key === "Delete";
            if (!selection.empty && (remove || !event.shiftKey)) return false;
            const link = key
              .getState(view.state)
              ?.find(
                (item) => titles.get(item.url) && (back ? item.to : item.from) === selection.head,
              );
            if (!link) return false;
            const next = back ? link.from : link.to;
            view.dispatch(
              remove
                ? tr.delete(link.from, link.to)
                : tr.setSelection(
                    TextSelection.create(doc, event.shiftKey ? selection.anchor : next, next),
                  ),
            );
            return true;
          },
        },
      }),
    ];
  },
});
