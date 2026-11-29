// Проверка бюджета горячих документов (скилл token-economy).
import { statSync } from 'node:fs';

const limits = { 'CLAUDE.md': 6 * 1024, 'STATUS.md': 12 * 1024 };
let ok = true;
for (const [file, max] of Object.entries(limits)) {
  const size = statSync(new URL(`../${file}`, import.meta.url)).size;
  const pass = size <= max;
  if (!pass) ok = false;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${file}: ${size} / ${max} bytes`);
}
process.exit(ok ? 0 : 1);
