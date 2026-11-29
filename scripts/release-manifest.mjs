// Собирает latest.json для выпуска: версия из package.json, размер и sha256 каждого файла.
// Запуск: node scripts/release-manifest.mjs <папка со сборками>. latest.json кладётся туда же
// и загружается в выпуск вместе со сборками — по нему программа узнаёт о новой версии (src/main/updater.js).
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// имя файла сборки → для какой системы
export const FILES = {
  'EasyLoad-Setup.exe': 'win-x64',
  'EasyLoad-mac.zip': 'mac',
  'EasyLoad-mac-arm64.zip': 'mac-arm64',
  'EasyLoad-mac-x64.zip': 'mac-x64',
};

const sha256 = (file) => new Promise((res, rej) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', d => h.update(d)).on('error', rej).on('end', () => res(h.digest('hex')));
});

export async function buildManifest(dir, version) {
  const files = {};
  for (const [name, key] of Object.entries(FILES)) {
    const f = join(dir, name);
    if (existsSync(f)) files[key] = { name, size: statSync(f).size, sha256: await sha256(f) };
  }
  if (!Object.keys(files).length) throw new Error(`в ${dir} нет файлов сборки: ${Object.keys(FILES).join(', ')}`);
  return { version, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) { console.error('Укажите папку со сборками'); process.exit(2); }
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const man = await buildManifest(dir, pkg.version);
  writeFileSync(join(dir, 'latest.json'), JSON.stringify(man, null, 1) + '\n');
  console.log(JSON.stringify(man, null, 1));
}
