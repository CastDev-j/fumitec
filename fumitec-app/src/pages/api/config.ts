import type { APIRoute } from 'astro';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const CONFIG_PATH = fileURLToPath(new URL('../../data/config.json', import.meta.url));

async function readConfig(): Promise<{ espUrl: string }> {
  try {
    const raw = await readFile(CONFIG_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return { espUrl: typeof parsed.espUrl === 'string' ? parsed.espUrl : '' };
  } catch {
    return { espUrl: '' };
  }
}

export const GET: APIRoute = async () => {
  const cfg = await readConfig();
  return Response.json(cfg);
};

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.json();
    const espUrl = typeof body?.espUrl === 'string' ? body.espUrl.trim() : '';
    if (espUrl && !espUrl.startsWith('ws')) {
      return Response.json({ error: 'La URL debe comenzar con ws:// o wss://' }, { status: 400 });
    }
    const current = await readConfig();
    await writeFile(CONFIG_PATH, JSON.stringify({ ...current, espUrl }, null, 2), 'utf-8');
    return Response.json({ ok: true, espUrl });
  } catch {
    return Response.json({ error: 'JSON inválido' }, { status: 400 });
  }
};