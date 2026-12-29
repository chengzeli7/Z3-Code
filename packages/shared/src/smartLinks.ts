export const feishuPrefix = "https://kaonai.feishu.cn/";

export function parseSmartLink(url: string) {
  if (url.length > 4096 || !url.startsWith(feishuPrefix) || /[\s\\\p{Cc}]/u.test(url)) return null;
  const match = /^(docx|wiki|sheets|base|slides)\/([a-zA-Z0-9]{1,128})\/?(?:[?#].*)?$/.exec(
    url.slice(feishuPrefix.length),
  );
  if (!match) return null;
  const kind = match[1] as "docx" | "wiki" | "sheets" | "base" | "slides";
  const token = match[2]!;
  return { kind, token, key: feishuPrefix + kind + "/" + token };
}

export type SmartLink = NonNullable<ReturnType<typeof parseSmartLink>>;

// Query strings and fragments stay in the original message, never in metadata requests.
export function createTitleResolver(load: (link: SmartLink) => Promise<string | null>) {
  const cache = new Map<string, { title: string | null; expires: number }>();
  const pending = new Map<string, Promise<string | null>>();
  return (url: string): Promise<string | null> => {
    const link = parseSmartLink(url);
    if (!link) return Promise.resolve(null);
    const { key } = link;
    const hit = cache.get(key);
    if (hit && hit.expires > performance.now()) return Promise.resolve(hit.title);
    const active = pending.get(key);
    if (active) return active;
    if (pending.size >= 32) return Promise.resolve(null);
    const request = Promise.resolve()
      .then(() => load(link))
      .then((value) => value?.trim().slice(0, 512) || null)
      .catch(() => null)
      .then((title) => {
        pending.delete(key);
        cache.delete(key);
        if (cache.size >= 512) cache.delete(cache.keys().next().value!);
        cache.set(key, { title, expires: performance.now() + (title ? 300_000 : 15_000) });
        return title;
      });
    pending.set(key, request);
    return request;
  };
}
