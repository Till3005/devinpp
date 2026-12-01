import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const sourceIcon = '/Applications/Devin.app/Contents/Resources/Devin.default.png';
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const outDir = join(root, 'design');
const pngOut = join(outDir, 'devinpp-app-icon.png');
const icnsOut = join(outDir, 'devinpp-app-icon.icns');
const workDir = join(tmpdir(), `devinpp-icon-${process.pid}`);

if (!existsSync(sourceIcon)) throw new Error(`missing source icon: ${sourceIcon}`);
if (!existsSync(chrome)) throw new Error(`missing Chrome: ${chrome}`);
mkdirSync(outDir, { recursive: true });
mkdirSync(workDir, { recursive: true });

const base64 = readFileSync(sourceIcon).toString('base64');
const composer = join(workDir, 'composer.html');
writeFileSync(composer, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:1024px;height:1024px;background:transparent;overflow:hidden}svg{display:block;width:1024px;height:1024px}</style><svg viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,${base64}" width="512" height="512"/><rect x="315" y="245" width="70" height="22" rx="11" fill="#fff"/><rect x="339" y="221" width="22" height="70" rx="11" fill="#fff"/></svg>`);

const shot = spawnSync(chrome, [
  '--headless', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
  '--window-size=1024,1024', '--default-background-color=00000000',
  `--screenshot=${pngOut}`, `file://${composer}`,
], { encoding: 'utf8' });
if (shot.status !== 0 || !existsSync(pngOut)) {
  throw new Error(`icon render failed: ${shot.stderr || shot.stdout}`);
}

const iconset = join(workDir, 'devinpp-app-icon.iconset');
mkdirSync(iconset, { recursive: true });
const sizes = [
  ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
];
for (const [name, size] of sizes) {
  const target = join(iconset, name);
  const resized = spawnSync('sips', ['-z', String(size), String(size), pngOut, '--out', target], { encoding: 'utf8' });
  if (resized.status !== 0) throw new Error(`sips failed for ${name}: ${resized.stderr || resized.stdout}`);
}
const icns = spawnSync('iconutil', ['-c', 'icns', iconset, '-o', icnsOut], { encoding: 'utf8' });
if (icns.status !== 0 || !existsSync(icnsOut)) throw new Error(`iconutil failed: ${icns.stderr || icns.stdout}`);
rmSync(workDir, { recursive: true, force: true });
console.log(`${pngOut}\n${icnsOut}`);
