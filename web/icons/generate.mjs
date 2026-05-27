// Genera PNGs en varias resoluciones desde icon.svg.
// Uso:
//   cd web/icons && node generate.mjs
// Requiere `sharp` instalado (global o en algún node_modules del path).

import sharp from 'sharp';
import fs from 'fs';
import path from 'path';

const __dirname = path.dirname(new URL(import.meta.url).pathname);
const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'));

// Tamaños y nombres:
// - 32      → favicon-32.png   (favicon clásico)
// - 180     → apple-touch.png  (iOS añadir a pantalla de inicio; tamaño recomendado)
// - 192/512 → icon-NNN.png     (manifest PWA, maskable)
const targets = [
  { size: 32,  name: 'favicon-32.png' },
  { size: 180, name: 'apple-touch.png' },
  { size: 192, name: 'icon-192.png' },
  { size: 512, name: 'icon-512.png' },
];

for (const { size, name } of targets) {
  await sharp(svg)
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(path.join(__dirname, name));
  console.log(`✓ ${name}`);
}
