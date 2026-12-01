import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const envPath = new URL('../../.env', import.meta.url);
const examplePath = new URL('../../.env.example', import.meta.url);

/** Sets keys in .env (creating it from .env.example), keeping every other line and comment as it was. */
export async function updateEnvFile(values: Record<string, string>) {
  if (!existsSync(envPath)) await copyFile(examplePath, envPath);
  const lines = (await readFile(envPath, 'utf8')).split('\n');
  const remaining = new Map(Object.entries(values));

  const updated = lines.map((line) => {
    const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
    if (!key || !remaining.has(key)) return line;
    const value = remaining.get(key)!;
    remaining.delete(key);
    return `${key}=${value}`;
  });
  for (const [key, value] of remaining) updated.push(`${key}=${value}`);
  await writeFile(envPath, updated.join('\n'));
}
