// Regenerates the Buen Info app icons:
//   public/assets/favicon.svg, icons/*.png, apple-touch-icon.png
//   design/icon-preview.png (contact sheet, not served)
// One-off tooling. Run from the repo root with:
//   npm install --no-save sharp && node scripts/build-icons.mjs
//
import sharp from "sharp";
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "public", "assets");
const DESIGN = resolve(ROOT, "design");

// Rounded version of Buen's asymmetric roof, using the original silhouette
// at https://www.buenkulturhus.no/-/img/L_Buen_sort2025.svg as the guide.
// Wide colour bands follow the waves on the Kulturhus favicon.
// Soften the whole background but keep the outline of the roof crisp.
// A tighter fold in the middle keeps the waves distinct at small sizes.
const background = `
  <defs>
    <filter id="haze" x="-40%" y="-60%" width="180%" height="220%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="30"/>
    </filter>
    <filter id="fold" x="-30%" y="-60%" width="160%" height="220%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="18"/>
    </filter>
  </defs>
  <rect width="512" height="512" fill="#00a7d5"/>
  <g filter="url(#haze)">
    <path fill="#00b670" d="M-96 -96H610V-34C264 -28 140 252-96 81Z"/>
    <path fill="#d6ed18" d="M-96 -96H358C266 6 95 103-96 48Z"/>
    <ellipse fill="#ffbf11" cx="14" cy="1" rx="118" ry="85"/>
    <path fill="#2542bc" d="M-96 80C114 309 408 40 608 20V608H-96Z"/>
    <path fill="#fb2999" d="M-96 291C111 134 279 307 608 15V608H-96Z"/>
  </g>
  <path fill="#5225ad" filter="url(#fold)" d="M-78 279C163 214 294 551 588 134V600H-78Z"/>
  <g filter="url(#haze)">
    <path fill="#ea164f" d="M-96 524C146 237 365 559 608 279V608H-96Z"/>
    <path fill="#ff7925" d="M-96 619C192 366 379 568 608 209V608H-96Z"/>
    <ellipse fill="#ffb61e" cx="520" cy="508" rx="112" ry="100"/>
  </g>`;
const mark = `
  <path fill="#fff" d="M42 202Q42 184 60 176C123 150 195 120 235 118C277 115 389 133 457 145Q473 148 473 165V170Q473 186 456 187L384 190C341 192 294 232 231 271L73 371Q42 391 42 355Z"/>`;

function svg(rounded, scale) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="Buen Info">
  ${rounded ? '<defs><clipPath id="tile"><rect width="512" height="512" rx="115"/></clipPath></defs>' : ""}
  <g${rounded ? ' clip-path="url(#tile)"' : ""}>${background}
    <g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${mark}</g>
  </g>
</svg>
`;
}

const roundedSvg = svg(true, 1);
const squareSvg = svg(false, 1);
const maskableSvg = svg(false, 0.75);

await mkdir(`${OUT}/icons`, { recursive: true });
await mkdir(DESIGN, { recursive: true });
await writeFile(`${OUT}/favicon.svg`, roundedSvg);

const render = (input, size, file) =>
  sharp(Buffer.from(input.replace('viewBox="0 0 512 512"', 'viewBox="-96 -96 704 704"')), { density: 144 })
    .extract({ left: 192, top: 192, width: 1024, height: 1024 })
    .resize(size, size)
    .png()
    .toFile(`${OUT}/${file}`);

await Promise.all([
  render(roundedSvg, 192, "icons/icon-192.png"),
  render(roundedSvg, 512, "icons/icon-512.png"),
  render(maskableSvg, 192, "icons/maskable-192.png"),
  render(maskableSvg, 512, "icons/maskable-512.png"),
  render(squareSvg, 180, "apple-touch-icon.png"),
]);

// Contact sheet: any, maskable in a circle mask with the safe zone drawn,
// apple touch under an iOS-style squircle, then the small sizes.
const inner = (src) => src.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const tileAt = (src, x, y, size, clip = "") =>
  `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 512 512">${clip ? `<g clip-path="url(#${clip})">` : ""}${inner(src)}${clip ? "</g>" : ""}</svg>`;
const row = (y, bg, fg) => {
  let x = 40;
  const parts = [`<rect x="0" y="${y}" width="1280" height="340" fill="${bg}"/>`];
  parts.push(tileAt(roundedSvg, x, y + 40, 256));
  parts.push(`<text x="${x + 128}" y="${y + 322}" fill="${fg}">any</text>`);
  x += 296;
  parts.push(tileAt(maskableSvg, x, y + 40, 256, "circle"));
  parts.push(`<circle cx="${x + 128}" cy="${y + 168}" r="${0.4 * 256}" fill="none" stroke="#ffffff" stroke-opacity=".4" stroke-dasharray="4 6"/>`);
  parts.push(`<text x="${x + 128}" y="${y + 322}" fill="${fg}">maskable</text>`);
  x += 296;
  parts.push(tileAt(squareSvg, x, y + 40, 256, "squircle"));
  parts.push(`<text x="${x + 128}" y="${y + 322}" fill="${fg}">apple</text>`);
  x += 296;
  for (const s of [96, 48, 32, 16]) {
    parts.push(tileAt(roundedSvg, x, y + 168 - s / 2, s));
    x += s + 24;
  }
  parts.push(`<text x="${x - 160}" y="${y + 322}" fill="${fg}">96 / 48 / 32 / 16</text>`);
  return parts.join("");
};
const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="680" viewBox="0 0 1280 680"
  font-family="sans-serif" font-size="18" text-anchor="middle">
  <defs>
    <clipPath id="circle"><circle cx="256" cy="256" r="256"/></clipPath>
    <clipPath id="squircle"><rect width="512" height="512" rx="114"/></clipPath>
  </defs>
  ${row(0, "#f4f2ef", "#1b1a1e")}
  ${row(340, "#2a2a2e", "#f5f3f0")}
</svg>`;
await sharp(Buffer.from(sheet)).png().toFile(`${DESIGN}/icon-preview.png`);

console.log("icons written");
