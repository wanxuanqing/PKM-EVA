import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import type { Catalog } from '../../src/types';
import pointer from '../../src/data/current.json' with { type: 'json' };
const currentCatalog = JSON.parse(readFileSync(`public${pointer.file}`, 'utf8')) as Catalog;
const dusclopsGlRank = currentCatalog.species.find((s) => s.id === 'dusclops')!.rankings.GL!.rank;

test('Cloudflare HTML redirects survive repeat visits, reopening and offline use', async ({
  page,
  context,
}) => {
  const root = resolve('dist');
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      // Cloudflare canonicalizes this path; Vite preview does not.
      if (url.pathname === '/index.html') {
        res.writeHead(307, { Location: '/' });
        res.end();
        return;
      }
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = resolve(root, `.${path}`);
      if (!file.startsWith(root + sep)) {
        res.writeHead(403);
        res.end();
        return;
      }
      const types: Record<string, string> = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.webmanifest': 'application/manifest+json',
      };
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': types[extname(path)] ?? 'text/plain',
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server port');
    const url = `http://127.0.0.1:${address.port}/`;
    await page.goto(url);
    await expect(page.getByText('Ready for offline use', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const readSavedIdb = async (targetPage: typeof page) =>
      targetPage.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('pkm-eva-calculations', 3);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const rec = await new Promise<{ value?: unknown } | undefined>((resolve, reject) => {
          const req = db.transaction('library').objectStore('library').get('saved');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        db.close();
        return JSON.stringify(rec?.value ?? null);
      });
    await expect.poll(() => readSavedIdb(page)).not.toBe('null');
    const saved = await readSavedIdb(page);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise<void>((r) =>
          navigator.serviceWorker.addEventListener('controllerchange', () => r(), { once: true }),
        );
    });
    for (let i = 0; i < 3; i++) {
      await page.reload();
      await expect(
        page.getByRole('article', { name: 'Dusclops Great League', exact: true }),
      ).toContainText(`#${dusclopsGlRank}`);
    }
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(url);
    await expect(
      reopened.getByRole('article', { name: 'Dusknoir Ultra League', exact: true }),
    ).toContainText('#154');
    await context.setOffline(true);
    await reopened.reload();
    await expect(
      reopened.getByRole('article', { name: 'Dusclops Great League', exact: true }),
    ).toContainText(`#${dusclopsGlRank}`);
    expect(await readSavedIdb(reopened)).toBe(saved);
    await reopened.close();
  } finally {
    await context.setOffline(false);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
