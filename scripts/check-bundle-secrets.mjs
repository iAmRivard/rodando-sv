import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';

const root = resolve(process.cwd(), process.argv[2] ?? 'dist');
const textExtensions = new Set(['.css', '.html', '.js', '.json', '.map', '.txt', '.xml']);
const forbidden = [
  { label: 'OpenAI-style API key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { label: 'ElevenLabs key header', pattern: /\bxi-api-key\b/gi },
  { label: 'secret environment variable', pattern: /\b(?:OPENAI|ELEVENLABS)_API_KEY\b/g },
  { label: 'local key file name', pattern: /\bapi-keys\.txt\b/gi },
  { label: 'private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
];

async function collectFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await collectFiles(path)));
    else if (entry.isFile() && textExtensions.has(extname(entry.name).toLowerCase())) files.push(path);
  }
  return files;
}

try {
  const rootStats = await stat(root);
  if (!rootStats.isDirectory()) throw new Error(`${root} is not a directory.`);

  const files = await collectFiles(root);
  const findings = [];
  for (const file of files) {
    const content = await readFile(file, 'utf8');
    for (const rule of forbidden) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(content)) findings.push(`${rule.label}: ${file}`);
    }
  }

  if (findings.length > 0) {
    throw new Error(`Potential secrets found in the production bundle:\n${findings.join('\n')}`);
  }

  process.stdout.write(`Bundle secret scan passed (${files.length} text files).\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}

