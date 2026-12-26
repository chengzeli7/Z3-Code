import sharp from "sharp";

import { encodePngIco, WINDOWS_ICON_SIZES } from "./icon-export.ts";

// Approximate the signed distance to a fifth-order superellipse at each pixel center.
async function roundedArtwork(source: string, size: number, highlight = false) {
  const pixels = await sharp(source)
    .resize(size, size, { kernel: sharp.kernel.lanczos3, fastShrinkOnLoad: false })
    .ensureAlpha()
    .raw()
    .toBuffer();
  const radius = size / 2;
  for (let y = 0; y < size; y++) {
    const v = Math.abs((y + 0.5) / radius - 1);
    for (let x = 0; x < size; x++) {
      const u = Math.abs((x + 0.5) / radius - 1);
      const gradient = 5 * Math.sqrt(u ** 8 + v ** 8);
      const inset = ((1 - u ** 5 - v ** 5) * radius) / Math.max(gradient, 0.001);
      const offset = (y * size + x) * 4;
      pixels[offset + 3] = Math.round(255 * Math.min(1, Math.max(0, inset + 0.5)));
      if (highlight && inset < 2) {
        const light = Math.min(1, (2 - inset) / 1.5) * (0.32 - 0.24 * (y / size));
        for (let i = offset; i < offset + 3; i++) {
          pixels[i] = Math.round(pixels[i]! * (1 - light) + 255 * light);
        }
      }
    }
  }
  return sharp(pixels, { raw: { width: size, height: size, channels: 4 } })
    .png()
    .toBuffer();
}

export async function renderBrandArtwork(source: string, ios: Buffer) {
  const body = await roundedArtwork(source, 824, true);
  const silhouette = await sharp({
    create: { width: 824, height: 824, channels: 4, background: "#0000003b" },
  })
    .composite([{ input: body, blend: "dest-in" }])
    .png()
    .toBuffer();
  const shadow = await sharp(silhouette)
    .extend({ top: 112, bottom: 88, left: 100, right: 100, background: "#00000000" })
    .png()
    .toBuffer();
  const macos = await sharp(shadow)
    .blur(14)
    .composite([{ input: body, left: 100, top: 100 }])
    .png()
    .toBuffer();
  const universal = await roundedArtwork(source, 1024);
  const resize = async (size: number) => {
    const pixels = await sharp(universal)
      .resize(size, size, { kernel: sharp.kernel.lanczos3 })
      .raw()
      .toBuffer();
    // Remove Lanczos ringing outside the contour without flattening the antialiased edge.
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i]! <= 3) pixels[i] = 0;
    }
    return sharp(pixels, { raw: { width: size, height: size, channels: 4 } })
      .png()
      .toBuffer();
  };
  const favicon16 = await resize(16);
  const favicon32 = await resize(32);
  const renditions = [];
  for (const size of WINDOWS_ICON_SIZES) {
    const contents = size === 16 ? favicon16 : size === 32 ? favicon32 : await resize(size);
    renditions.push({ size, contents });
  }
  return {
    ios: await sharp(ios).png().toBuffer(),
    macos,
    universal,
    marketing: await sharp(universal).webp({ quality: 92 }).toBuffer(),
    // Apple applies the home-screen mask itself.
    appleTouch: await sharp(source)
      .resize(180, 180, { kernel: sharp.kernel.lanczos3, fastShrinkOnLoad: false })
      .png()
      .toBuffer(),
    webIcon192: await resize(192),
    webIcon512: await resize(512),
    favicon16,
    favicon32,
    faviconIco: encodePngIco(renditions.filter(({ size }) => [16, 32, 48].includes(size))),
    windowsIco: encodePngIco(renditions),
  };
}
