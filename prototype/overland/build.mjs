// Package only the standalone preview. No build step on the public game.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sheets } from '../../public/lib/overland.mjs';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const read = (f) => readFileSync(f, 'utf8');
const bytes = (f) => readFileSync(f).toString('base64');
const data = Object.fromEntries(
  sheets.map((id) => [id, 'data:image/webp;base64,' + bytes('../../public/assets/overland/' + id + '.webp')])
);
const bundle = await build({
  absWorkingDir: process.cwd(),
  entryPoints: ['preview.mjs'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  write: false,
});
const js = 'const sources=' + JSON.stringify(data) + ';\n' + bundle.outputFiles[0].text;
const file = read('preview.html')
  .replace('@@FONT@@', () => bytes('bitter.woff2'))
  .replace('@@LICENSE@@', () => read('OFL.txt').replaceAll('<', '&lt;'))
  .replace('@@SCRIPT@@', () => js.replaceAll('</script', '<\\/script'));
writeFileSync('Oregon-Trail-Illustrated.html', file);
console.log('Standalone travel preview built', Math.round(Buffer.byteLength(file) / 1e5) / 10, 'MB');
