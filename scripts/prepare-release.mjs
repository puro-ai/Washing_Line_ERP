import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const production = 'kzwuycfgvztlvyfbkimh';
const [mode, destination] = process.argv.slice(2);
if (!['dashboard', 'staging'].includes(mode) || !destination) {
  throw new Error('Usage: node scripts/prepare-release.mjs <dashboard|staging> <new-output-directory>');
}
const output = resolve(destination);
if (mode === 'dashboard') {
  const source = join(root, 'supabase/functions/password-management');
  const validator = await readFile(join(source, 'validation.ts'), 'utf8');
  const entry = await readFile(join(source, 'index.ts'), 'utf8');
  const localImport = /^import \{ passwordRequest, sessionId \} from "\.\/validation\.ts";$/m;
  if (!localImport.test(entry)) throw new Error('Validator import changed. Review the Dashboard bundle.');
  await mkdir(output);
  await writeFile(join(output, 'index.ts'), entry.replace(localImport, () => validator));
} else {
  const ref = process.env.FGMS_STAGING_PROJECT_REF;
  const key = process.env.FGMS_STAGING_PUBLISHABLE_KEY;
  if (!ref || !/^[a-z0-9]{20}$/.test(ref) || ref === production) {
    throw new Error('Set FGMS_STAGING_PROJECT_REF to a separate hosted Supabase project.');
  }
  if (!key || !/^sb_publishable_[\w-]+$/.test(key)) {
    throw new Error('Set FGMS_STAGING_PUBLISHABLE_KEY to the staging project publishable key.');
  }
  const html = await readFile(join(root, 'index.html'), 'utf8');
  const files = new Set(['index.html', ...Array.from(
    html.matchAll(/(?:src|href)="([\w.-]+\.(?:js|css|json))(?:\?[^"]*)?"/g), match => match[1]
  )]);
  const assets = await Promise.all([...files].map(async file => {
    let source = await readFile(join(root, basename(file)), 'utf8');
    if (file === 'fgms-core.js') {
      const oldKey = /const SUPABASE_PUBLISHABLE_KEY='sb_publishable_[\w-]+';/;
      if (!source.includes(production) || !oldKey.test(source)) throw new Error('Review changed Supabase configuration.');
      source = source.replace(production, ref)
        .replace(oldKey, () => `const SUPABASE_PUBLISHABLE_KEY='${key}';`);
    }
    if (source.includes(production)) throw new Error(`Production project reference found in ${file}.`);
    return [file, source];
  }));
  await mkdir(output);
  await Promise.all(assets.map(([file, source]) => writeFile(join(output, file), source)));
}
console.log(output);
