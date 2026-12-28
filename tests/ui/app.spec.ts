import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { Catalog } from '../../src/types';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import pointer from '../../src/data/current.json' with { type: 'json' };
const currentCatalog = JSON.parse(readFileSync(`public${pointer.file}`, 'utf8')) as Catalog;
const dusclopsGlRank = currentCatalog.species.find((s) => s.id === 'dusclops')!.rankings.GL!.rank;
const rillaboomGrassRank = currentCatalog.species
  .find((s) => s.id === 'rillaboom')!
  .raid.flatMap((r) => r.moveSets ?? [])
  .find((m) => m.type === 'grass')!.rank;
const poisonMaxAvailable = currentCatalog.maxBattles!.byType.find(
  (t) => t.type === 'poison',
)!.available;
const search = async (page: Page, name: string) => {
  await page.getByRole('combobox', { name: 'Pokémon name' }).fill(name);
  await page.getByRole('combobox', { name: 'Pokémon name' }).press('Enter');
};
const stable = async (page: Page) => {
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
};
const offlineReady = async (page: Page) => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // Activation can precede clients.claim(); wait until this page is controlled.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
};

test('two valid IV digits advance focus without skipping invalid or single digits', async ({
  page,
}) => {
  await page.goto('/');
  const attack = page.getByLabel('Attack', { exact: true });
  const defense = page.getByLabel('Defense', { exact: true });
  const hp = page.getByLabel('HP', { exact: true });
  await attack.fill('');
  await attack.pressSequentially('1');
  await expect(attack).toBeFocused();
  await attack.pressSequentially('5');
  await expect(defense).toBeFocused();
  await page.keyboard.type('09');
  await expect(defense).toHaveValue('09');
  await expect(hp).toBeFocused();
  await page.keyboard.type('15');
  await expect(hp).toBeFocused();
  await expect(hp).toHaveValue('15');
  await attack.fill('99');
  await expect(attack).toBeFocused();
  await expect(attack).toHaveAttribute('aria-invalid', 'true');
});

test('species pictures change with selection and fail gracefully', async ({ page }) => {
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) =>
    route.request().url().endsWith('/25.png')
      ? route.abort()
      : route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><circle cx="72" cy="72" r="50"/></svg>',
        }),
  );
  await page.goto('/');
  await expect(
    page.getByRole('img', { name: 'Standard species artwork for Pokédex #355' }),
  ).toBeVisible();
  await search(page, 'Pikachu');
  await expect(page.getByText('Picture unavailable offline or from source.')).toBeVisible();
  await stable(page);
  await search(page, 'Duskull');
  await expect(
    page.getByRole('img', { name: 'Standard species artwork for Pokédex #355' }),
  ).toBeVisible();
});
test('regional artwork follows form changes and resets a failed picture for the same dex', async ({
  page,
}) => {
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) =>
    route.request().url().endsWith('/713.png')
      ? route.abort()
      : route.fulfill({
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"/>',
        }),
  );
  await page.goto('/');
  await search(page, 'Avalugg');
  await page.getByLabel('Form', { exact: true }).selectOption('avalugg');
  await expect(page.getByText('Picture unavailable offline or from source.')).toBeVisible();
  await page.getByLabel('Form', { exact: true }).selectOption('avalugg_hisuian');
  const image = page.getByRole('img', {
    name: 'Form artwork for Avalugg (Hisuian)',
    exact: true,
  });
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('src', /\/10243\.png$/);
  for (const [name, id, number] of [
    ['Typhlosion', 'typhlosion_hisuian', '10233'],
    ['Growlithe', 'growlithe_hisuian', '10229'],
  ]) {
    await search(page, name);
    await page.getByLabel('Form', { exact: true }).selectOption(id);
    await expect(
      page.getByRole('img', { name: `Form artwork for ${name} (Hisuian)`, exact: true }),
    ).toHaveAttribute('src', new RegExp(`/${number}\\.png$`));
  }
});
test('percentile default upgrades once while preserving later custom preferences', async ({
  page,
}) => {
  await page.goto('/');
  await stable(page);
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await expect(page.getByLabel('PvP percentile threshold')).toHaveValue('95');
  await page.evaluate(() =>
    localStorage.setItem('pkm-eva:preferences', JSON.stringify({ threshold: 90 })),
  );
  await page.reload();
  await stable(page);
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await expect(page.getByLabel('PvP percentile threshold')).toHaveValue('95');
  await page.getByLabel('PvP percentile threshold').fill('90');
  await stable(page);
  await page.reload();
  await stable(page);
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await expect(page.getByLabel('PvP percentile threshold')).toHaveValue('90');
});
test('gym defenders get a separate role and keep advice without an IV cutoff', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await search(page, 'Chansey');
  await stable(page);
  await expect(page.getByText('Useful for gym defense.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Gym Defense/ }).click();
  const card = page.getByRole('article', { name: 'Chansey Gym Defense', exact: true });
  await expect(card).toContainText('S tier');
  await expect(card).toContainText('No minimum IV percentage');
  await expect(card).not.toContainText('IV rank');
  await card.getByText('Details & requirements', { exact: true }).click();
  await expect(card.getByRole('link', { name: 'Gym-defense tiers source' })).toBeVisible();
  await noOverflow(page);
  await page.reload();
  await search(page, 'Chansey');
  await stable(page);
  await expect(
    page.getByRole('article', { name: 'Chansey Gym Defense', exact: true }),
  ).toBeVisible();
});
async function noOverflow(page: Page) {
  const dims = await page.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(dims.scroll).toBeLessThanOrEqual(dims.width);
}
test('expanded raid moves retain type roles and export the same catalog datasheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto('/');
  await search(page, 'chandelure');
  await page.getByLabel('Form', { exact: true }).selectOption('chandelure');
  await stable(page);
  const card = page.getByRole('article', { name: 'Chandelure Raids', exact: true });
  await card.getByText('Details & requirements').click();
  await expect(card).toContainText('Hex');
  await expect(card).toContainText('Shadow Ball');
  await expect(card).toContainText('ghost · A tier');
  await expect(card).not.toContainText('Fire Spin');
  await expect(card).not.toContainText('Overheat');
  await expect(card.getByRole('link', { name: 'Raid evidence' })).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\/mgrann03\/pokemon-resources\/blob\/[0-9a-f]+\/pogo_pkm\.min\.json#ghost$/,
  );
  await noOverflow(page);
  await page.getByRole('button', { name: 'Data', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Moves datasheet' })).toBeVisible();
  const link = page.getByRole('link', { name: 'Download moves datasheet (JSON)' });
  const url = await link.getAttribute('href');
  const response = await page.request.get(url!);
  expect(response.ok()).toBe(true);
  const sheet = await response.json();
  expect(
    sheet.rows.some(
      (r: { id: string; role: string; attackingType: string; includedInApp: boolean }) =>
        r.id === 'chandelure' &&
        r.role === 'Raid' &&
        r.attackingType === 'ghost' &&
        r.includedInApp,
    ),
  ).toBe(true);
  await noOverflow(page);
});
test('Nidoran, costume and Mega gender controls follow the selected form', async ({ page }) => {
  await page.goto('/');
  await stable(page);
  await page.getByText('Level & comparison settings', { exact: true }).click();
  const gender = page.getByRole('combobox', { name: 'Gender', exact: true });
  for (const [query, id, expected] of [
    ['nidoran male', 'nidoran_male', 'male'],
    ['nidoran female', 'nidoran_female_shadow', 'female'],
    ['gallade', 'gallade_mega', 'male'],
    ['mewtwo', 'mewtwo_mega_x', 'genderless'],
    ['pikachu libre', 'pikachu_libre', 'female'],
  ]) {
    await search(page, query);
    await page.getByLabel('Form', { exact: true }).selectOption(id);
    await expect(gender).toHaveValue(expected);
    await expect(gender).toBeDisabled();
  }
  await search(page, 'golisopod');
  await page.getByLabel('Form', { exact: true }).selectOption('golisopodsh');
  await expect(
    page.getByText('Gender is unverified for this exact catalog form.', { exact: false }),
  ).toBeVisible();
});
for (const width of [360, 390, 430, 1280])
  test(`phone/desktop layout and calculator at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await stable(page);
    const card = page.getByRole('article', { name: 'Dusclops Great League', exact: true });
    await expect(card).toContainText(`#${dusclopsGlRank}`);
    await expect(card).toContainText('98.53%');
    await noOverflow(page);
    await card.getByText('Details & requirements').click();
    await expect(card).toContainText('1,493 / 44.5');
    await noOverflow(page);
    await page.screenshot({ path: `docs/screenshots/assessment-${width}.png`, fullPage: true });
    if (width === 390) await page.screenshot({ path: 'docs/screenshots/phone-viewport.png' });
    await search(page, 'zygarde complete');
    await stable(page);
    await noOverflow(page);
    await page.getByRole('button', { name: 'Data', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Catalog audit' })).toBeVisible();
    await noOverflow(page);
    expect(errors).toEqual([]);
  });
test('accessible controls, text contrast, expanded details, and source explanations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await stable(page);
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await page.getByText('Collection & copy details', { exact: true }).click();
  await page
    .getByRole('article', { name: 'Dusclops Great League', exact: true })
    .getByText('Details & requirements')
    .click();
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual(
    [],
  );
  await page.getByRole('button', { name: 'Data', exact: true }).click();
  expect(
    (
      await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
    ).violations.map((v) => v.id),
  ).toEqual([]);
});
test('a corrupt or mixed-version catalog produces a clear error', async ({ page }) => {
  await page.route('**/data/catalog-*.json', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.version = 'incorrect-version';
    await route.fulfill({ response, json: data });
  });
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('different version');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});
test('a complete update waits for explicit reload and then activates', async ({ page }) => {
  const root = resolve('dist');
  let next = false;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = resolve(root, `.${path}`);
      if (!file.startsWith(root + sep)) {
        res.writeHead(403);
        res.end();
        return;
      }
      let body = await readFile(file);
      if (path === '/sw.js' && next)
        body = Buffer.from(
          body.toString().replace("const CACHE = 'pkm-eva-", "const CACHE = 'pkm-eva-update-test-"),
        );
      const types: Record<string, string> = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.webmanifest': 'application/manifest+json',
      };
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
    if (!address || typeof address === 'string') throw new Error('No test server port.');
    let navigations = 0;
    page.on('framenavigated', (f) => {
      if (f === page.mainFrame()) navigations++;
    });
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await stable(page);
    await expect(page.getByText('Ready for offline use', { exact: true })).toBeVisible();
    next = true;
    await page.evaluate(async () => {
      const r = await navigator.serviceWorker.ready;
      await r.update();
    });
    await expect(page.getByRole('button', { name: 'Update & reload' })).toBeVisible();
    expect(navigations).toBe(1);
    expect(
      await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting),
    ).toBe(true);
    await page.getByRole('button', { name: 'Update & reload' }).click();
    await page.waitForEvent('load');
    await stable(page);
    expect(navigations).toBe(2);
    await expect(page.getByRole('button', { name: 'Update & reload' })).toHaveCount(0);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
test('keyboard search, forms, malformed IVs, saved notes and collection flags', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await stable(page);
  const input = page.getByRole('combobox', { name: 'Pokémon name' });
  await input.fill('no-such-pokemon');
  await expect(page.getByText('No matches. Try')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('listbox')).toBeHidden();
  await input.fill('shadow duskull');
  await input.press('Enter');
  await stable(page);
  await expect(page.getByRole('heading', { name: 'Duskull (Shadow)', exact: true })).toBeVisible();
  await page.getByLabel('Form', { exact: true }).selectOption('duskull');
  await stable(page);
  await page.getByLabel('Attack', { exact: true }).fill('16');
  await expect(page.getByText('Enter a whole number')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByLabel('Paste all three IVs').fill('1/12/13');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await stable(page);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: /Saved/ }).click();
  await expect(page.getByRole('heading', { name: 'Duskull', exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /Saved/ }).click();
  await page.getByRole('button', { name: 'Open assessment' }).click();
  await stable(page);
  await page.getByText('Collection & copy details', { exact: true }).click();
  await page.getByLabel('Shiny', { exact: true }).check();
  await expect(page.locator('.verdict')).toContainText('There’s more to this copy.');
  await noOverflow(page);
});
test('advanced settings preserve theoretical ranks and separate regional branches', async ({
  page,
}) => {
  await page.goto('/');
  await stable(page);
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await page.getByLabel('Current level', { exact: true }).fill('50');
  await stable(page);
  const card = page.getByRole('article', { name: 'Dusclops Great League', exact: true });
  await expect(card).toContainText('Already over the cap');
  await expect(card).toContainText(`#${dusclopsGlRank}`);
  await page.getByLabel('Current level', { exact: true }).fill('');
  await page.getByLabel('Best Buddy boost').check();
  await stable(page);
  await expect(page.getByText('Effective maximum: level 51')).toBeVisible();
  await search(page, 'ralts');
  await stable(page);
  await page.getByRole('combobox', { name: 'Gender', exact: true }).selectOption('female');
  await stable(page);
  await expect(
    page.getByRole('article', { name: 'Dynamax Gallade Max Battles', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Gender', exact: true }).selectOption('male');
  await stable(page);
  await expect(
    page.getByRole('article', { name: 'Dynamax Gallade Max Battles', exact: true }),
  ).not.toHaveCount(0);
});
test('ML and raids share an explicit IV-sum preference without losing ML ranks', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await page.goto('/');
  await search(page, 'metagross');
  await page.getByLabel('Form', { exact: true }).selectOption('metagross');
  await page.getByLabel('Paste all three IVs').fill('15/15/14');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await stable(page);
  const ml = page.getByRole('article', { name: 'Metagross Master League', exact: true });
  const raid = page.getByRole('article', { name: 'Metagross Raids', exact: true });
  for (const card of [ml, raid]) {
    await expect(card.getByText('Ideal IVs', { exact: true })).toHaveCount(0);
    await expect(card).toContainText('97.8%');
    await expect(card).toContainText('overall IVs strictly above 90%');
    await expect(card).toContainText('Meets preference');
  }
  await expect(ml).toContainText('Stat-product percentile');
  await expect(ml).toContainText('99.93%');
  await expect(ml).toContainText('IV rank (stat product)');
  await ml.getByText('Details & requirements').click();
  await expect(ml).toContainText('99.419%');
  await noOverflow(page);
});

test('gender-specific forms synchronize controls and older saved assessments', async ({ page }) => {
  await page.goto('/');
  await search(page, 'oinkologne');
  await page.getByLabel('Form', { exact: true }).selectOption('oinkologne_female');
  await page.getByText('Level & comparison settings', { exact: true }).click();
  const gender = page.getByRole('combobox', { name: 'Gender', exact: true });
  await expect(gender).toHaveValue('female');
  await expect(gender).toBeDisabled();
  await stable(page);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // Read the newly saved IndexedDB record and write an older legacy localStorage version
  // with mismatched gender to verify both legacy migration and gender lock synchronization.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('pkm-eva-calculations', 3);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const record = await new Promise<{ value: Array<{ settings: { gender: string } }> }>(
      (resolve, reject) => {
        const req = db.transaction('library').objectStore('library').get('saved');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      },
    );
    const legacy = structuredClone(record.value);
    legacy[0].settings.gender = 'male';
    localStorage.setItem('pkm-eva:saved', JSON.stringify(legacy));
    db.close();
  });
  await page.reload();
  await page.getByRole('button', { name: /Saved/ }).click();
  await page.getByRole('button', { name: 'Open assessment' }).click();
  expect(await page.evaluate(() => localStorage.getItem('pkm-eva:saved'))).toBeNull();
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await expect(gender).toHaveValue('female');
  await expect(gender).toBeDisabled();
  await page.getByLabel('Form', { exact: true }).selectOption('oinkologne');
  await expect(gender).toHaveValue('male');
  await search(page, 'jellicent');
  await expect(gender).toBeEnabled();
  await gender.selectOption('female');
  await expect(
    page.getByText('Male and female appearances share this battle record:', { exact: false }),
  ).toBeVisible();
});

test('production caches complete assets and calculations survive offline reload', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await stable(page);
  await expect(page.getByText('Ready for offline use', { exact: true })).toBeVisible();
  await offlineReady(page);
  await context.setOffline(true);
  await page.reload();
  await stable(page);
  await expect(
    page.getByRole('article', { name: 'Dusknoir Ultra League', exact: true }),
  ).toContainText('#154');
  await search(page, 'eevee');
  await stable(page);
  await expect(page.getByRole('heading', { name: 'Eevee', exact: true })).toBeVisible();
  await noOverflow(page);
  await context.setOffline(false);
});

test('alternate forms keep distinct images and unsupported costumes do not borrow the base picture', async ({
  page,
}) => {
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"/>',
    }),
  );
  await page.goto('/');
  for (const [name, forms] of [
    [
      'Shaymin',
      [
        ['shaymin_land', '492'],
        ['shaymin_sky', '10006'],
        ['shaymin_land', '492'],
      ],
    ],
    [
      'Giratina',
      [
        ['giratina_altered', '487'],
        ['giratina_origin', '10007'],
      ],
    ],
    [
      'Charizard',
      [
        ['charizard_mega_x', '10034'],
        ['charizard_mega_y', '10035'],
      ],
    ],
  ] as const) {
    await search(page, name);
    for (const [id, number] of forms) {
      await page.getByLabel('Form', { exact: true }).selectOption(id);
      await expect(page.locator('.pokemon-picture img')).toHaveAttribute(
        'src',
        new RegExp(`/${number}\\.png$`),
      );
    }
  }
  await search(page, 'Pikachu');
  await page.getByLabel('Form', { exact: true }).selectOption('pikachu_flying');
  await expect(page.getByText('Picture unavailable for this form.')).toBeVisible();
  await expect(page.locator('.pokemon-picture img')).toHaveCount(0);
  await page.getByLabel('Form', { exact: true }).selectOption('pikachu');
  await expect(page.locator('.pokemon-picture img')).toHaveAttribute('src', /\/25\.png$/);
});

test('Top 50 lists league ideals, moves and type-specific raid shortlists on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"/>',
    }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Top 50', exact: true }).click();
  const cards = page.locator('.top-card');
  await expect(cards).toHaveCount(50);
  await expect(cards.first()).toContainText('PvPoke #1');
  await expect(cards.first().getByLabel('Evolution line')).toContainText('Meltan → Melmetal');
  expect(await page.locator('.top-evolution').count()).toBeGreaterThan(0);
  await expect(page.getByText('No earlier evolution listed.')).toHaveCount(0);
  await expect(cards.first().locator('.top-ivs')).toHaveText(/Best IVs: \d+ \/ \d+ \/ \d+/);
  // Quick filter finds a Top 50 Pokémon by earlier evolution name
  await page.getByLabel('Filter Top 50 by Pokémon').fill('Meltan');
  await expect(cards.first()).toContainText('Melmetal');
  await page.getByLabel('Filter Top 50 by Pokémon').fill('');
  await expect(cards).toHaveCount(50);
  await expect(cards.first()).toContainText('Elite TM');
  await expect(cards.first().locator('img')).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/top50-mobile.png' });
  const accessibility = await new AxeBuilder({ page }).include('.top-pokemon').analyze();
  expect(accessibility.violations).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'docs/screenshots/top50-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Ultra League', exact: true }).click();
  await expect(cards).toHaveCount(50);
  await expect(cards.first().locator('.top-ivs')).toHaveText(/Best IVs: \d+ \/ \d+ \/ \d+/);
  await page.getByRole('button', { name: 'Master League', exact: true }).click();
  await expect(page.locator('.top-ivs')).toHaveCount(0);
  await page.getByRole('button', { name: 'Raids', exact: true }).click();
  await expect(cards).toHaveCount(50);
  await expect(cards.first()).toContainText('Type rank #');
  await expect(page.locator('.top-ivs')).toHaveCount(0);
  await page.getByLabel('Attack type').selectOption('fire');
  const charizard = page.getByRole('article', { name: 'Charizard (Mega Y)', exact: true });
  await expect(charizard.getByLabel('Evolution line')).toContainText(
    'Charmander → Charmeleon → Charizard → Charizard (Mega Y)',
  );
  await expect(cards.first()).toContainText('fire');
  await expect(page.locator('.top-raid-set strong').filter({ hasNotText: 'fire' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Assess', exact: true }).click();
  await expect(page.getByLabel('Attack', { exact: true })).toHaveValue('1');
});

test('Mega raid value appears from Starly, Staravia and Staraptor with the full path and requirements', async ({
  page,
}) => {
  await page.goto('/');
  for (const name of ['Starly', 'Staravia', 'Staraptor']) {
    await search(page, name);
    await stable(page);
    const card = page.getByRole('article', { name: 'Staraptor (Mega) Raids', exact: true });
    await expect(card).toBeVisible();
    await expect(card).toContainText('RAID VALUE VIA MEGA / PRIMAL');
    await expect(card).toContainText(`${name} →`);
    await card.getByText('Details & requirements').click();
    await expect(card).toContainText('Mega Level');
    await expect(card).toContainText('Gust');
    await expect(card).toContainText('Brave Bird+');
    await expect(card).toContainText('IVs');
  }
  await search(page, 'Starly');
  await page.getByLabel('Form', { exact: true }).selectOption('starly_shadow');
  await stable(page);
  await expect(
    page.getByRole('article', { name: 'Staraptor (Mega) Raids', exact: true }),
  ).toHaveCount(0);
});

test('Rillaboom exposes separate tiered raid and PvP moves and earlier evolution recommendations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/');
  await search(page, 'Rillaboom');
  await stable(page);
  const raid = page.getByRole('article', { name: 'Rillaboom Raids', exact: true });
  await expect(raid).toContainText('S tier');
  await expect(raid.getByText('Ideal IVs', { exact: true })).toHaveCount(0);
  await raid.getByText('Details & requirements').click();
  await expect(raid).toContainText(`grass · S tier · Type rank #${rillaboomGrassRank}`);
  await expect(raid).toContainText('Razor Leaf');
  await expect(raid).toContainText('Frenzy Plant *');
  const pvp = page.getByRole('article', { name: 'Rillaboom Ultra League', exact: true });
  await pvp.getByText('Details & requirements').click();
  await expect(pvp).toContainText('Drum Beating');
  await expect(pvp).toContainText('Earth Power');
  await noOverflow(page);
  await page.screenshot({ path: 'docs/screenshots/rillaboom-raid-tiers.png' });
  await search(page, 'Grookey');
  await stable(page);
  await expect(page.getByRole('article', { name: 'Rillaboom Raids', exact: true })).toBeVisible();
});

test('Max Battles shows top five per type with distinct forms, correct moves and offline data', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"/>',
    }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Top 50', exact: true }).click();
  await page.getByRole('button', { name: 'Max Battles', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Max Battle recommendations', exact: true }),
  ).toBeVisible();
  expect(await page.locator('.max-card').count()).toBeGreaterThan(50);
  await page.getByLabel('Max attack type').selectOption('grass');
  await expect(page.locator('.max-card')).toHaveCount(3);
  await expect(page.getByRole('article', { name: 'Dynamax Leafeon', exact: true })).toHaveCount(0);
  const gmax = page.getByRole('article', { name: 'Gigantamax Rillaboom', exact: true });
  const dmax = page.getByRole('article', { name: 'Dynamax Rillaboom', exact: true });
  await expect(gmax).toContainText('G-Max Drum Solo');
  await expect(gmax).toContainText('grass · #1');
  await expect(dmax).toContainText('Max Overgrowth');
  await expect(dmax).toContainText('Razor Leaf');
  await expect(gmax.locator('img')).not.toHaveAttribute('src', /\/812\.png$/);
  await expect(page.locator('.max-card .top-ivs')).toHaveCount(0);
  await noOverflow(page);
  const accessibility = await new AxeBuilder({ page })
    .include('[aria-label="Max Battle recommendations"]')
    .analyze();
  expect(accessibility.violations).toEqual([]);
  await page.screenshot({ path: 'docs/screenshots/max-battles-mobile.png' });
  await page.getByLabel('Max attack type').selectOption('poison');
  await expect(page.locator('.max-card')).toHaveCount(3);
  await expect(
    page.getByText(`Only ${poisonMaxAvailable} options are listed for poison.`, { exact: false }),
  ).toBeVisible();
  await page.getByLabel('Max attack type').selectOption('fighting');
  await expect(
    page.getByRole('article', { name: 'Gigantamax Machamp', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('article', { name: 'Dynamax Machamp', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await noOverflow(page);
  await page.screenshot({ path: 'docs/screenshots/max-battles-desktop.png' });
  await offlineReady(page);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'Top 50', exact: true }).click();
  await page.getByRole('button', { name: 'Max Battles', exact: true }).click();
  await page.getByLabel('Max attack type').selectOption('grass');
  await expect(
    page.getByRole('article', { name: 'Gigantamax Rillaboom', exact: true }),
  ).toContainText('G-Max Drum Solo');
});

test('Useful paths includes A-or-better Max evolutions and copy capability conditions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"/>',
    }),
  );
  await page.goto('/');
  await search(page, 'Grookey');
  await stable(page);
  await page
    .getByRole('group', { name: 'Filter roles' })
    .getByRole('button', { name: /^Max Battles/ })
    .click();
  const card = page.getByRole('article', { name: 'Dynamax Rillaboom Max Battles', exact: true });
  await expect(card).toBeVisible();
  await expect(card).toContainText('Grookey → Thwackey → Rillaboom');
  const moves = card.getByRole('region', { name: 'Dynamax Rillaboom suggested Max attacks' });
  await expect(moves).toBeHidden();
  await card.getByText('Details & requirements').click();
  await expect(moves).toBeVisible();
  await expect(moves.locator('dt')).toContainText([
    'Fast move',
    'Max Attack',
    'Fast move',
    'Max Attack',
  ]);
  await expect(moves.getByText('Attacker · A tier', { exact: true })).toHaveCount(0);
  await expect(card).toContainText('grass · A tier · Type rank #3');
  await expect(card).toContainText('Max Overgrowth');
  await expect(card).toContainText('Check Max capability');
  await expect(
    page.getByRole('article', { name: 'Gigantamax Rillaboom Max Battles', exact: true }),
  ).toHaveCount(0);
  await expect(card).toContainText('Ordinary copies do not gain Max capability through evolution.');
  await noOverflow(page);
  const a11y = await new AxeBuilder({ page }).include('.role-Max').analyze();
  expect(a11y.violations).toEqual([]);
  await card.screenshot({ path: 'docs/screenshots/max-useful-path-mobile.png' });
  await search(page, 'Rillaboom');
  await stable(page);
  await page
    .getByRole('group', { name: 'Filter roles' })
    .getByRole('button', { name: /^Max Battles/ })
    .click();
  await expect(
    page.getByRole('article', { name: 'Gigantamax Rillaboom Max Battles', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('article', { name: 'Dynamax Rillaboom Max Battles', exact: true }),
  ).toBeVisible();
  await search(page, 'Bounsweet');
  await stable(page);
  await expect(
    page.getByRole('group', { name: 'Filter roles' }).getByRole('button', { name: /^Max Battles/ }),
  ).toHaveCount(0);
  await expect(page.locator('.role-Max')).toHaveCount(0);
});

test('Max defender and healer roles have separate tiers, paths, move labels and offline lists', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.route('https://raw.githubusercontent.com/PokeAPI/sprites/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"/>',
    }),
  );
  await page.goto('/');
  await search(page, 'Wailmer');
  await stable(page);
  await page
    .getByRole('group', { name: 'Filter roles' })
    .getByRole('button', { name: /^Max Battles/ })
    .click();
  const wailord = page.getByRole('article', { name: 'Dynamax Wailord Max Battles', exact: true });
  await expect(wailord).toContainText('Healer · A tier');
  await expect(wailord).toContainText('Wailmer → Wailord');
  await expect(wailord).toContainText('Max Spirit');
  await expect(wailord).toContainText('Check Max capability');
  await expect(
    wailord.getByRole('region', { name: 'Dynamax Wailord Healer recommendation' }),
  ).toBeHidden();
  await wailord.getByText('Details & requirements').click();
  await expect(
    wailord.getByRole('region', { name: 'Dynamax Wailord Healer recommendation' }),
  ).toBeVisible();
  await noOverflow(page);
  await wailord.screenshot({ path: 'docs/screenshots/max-healer-useful-path.png' });
  await search(page, 'Beldum');
  await stable(page);
  const metagross = page.getByRole('article', {
    name: 'Dynamax Metagross Max Battles',
    exact: true,
  });
  await metagross.getByText('Details & requirements').click();
  await expect(metagross).toContainText('Defender · A tier');
  await expect(metagross).toContainText('Beldum → Metang → Metagross');
  await expect(metagross).toContainText('Fury Cutter');
  await expect(metagross).toContainText('Shadow Claw · Elite / event move');
  await page.getByRole('button', { name: 'Top 50', exact: true }).click();
  await page.getByRole('button', { name: 'Max Battles', exact: true }).click();
  const roles = page.getByRole('group', { name: 'Max Battle role' });
  await roles.getByRole('button', { name: 'Healer', exact: true }).click();
  await expect(page.locator('.max-card')).toHaveCount(12);
  await expect(page.getByLabel('Max attack type')).toHaveCount(0);
  const blissey = page.getByRole('article', { name: 'Dynamax Blissey', exact: true });
  await expect(blissey).toContainText('Healer · S tier');
  await expect(blissey).toContainText('Max Spirit');
  await expect(blissey).not.toContainText('Defender');
  await expect(page.getByRole('article', { name: 'Dynamax Chansey', exact: true })).toHaveCount(0);
  await noOverflow(page);
  const a11y = await new AxeBuilder({ page })
    .include('[aria-label="Max Battle recommendations"]')
    .analyze();
  expect(a11y.violations).toEqual([]);
  await page.screenshot({ path: 'docs/screenshots/max-healers-mobile.png' });
  await roles.getByRole('button', { name: 'Defender', exact: true }).click();
  await expect(page.locator('.max-card')).toHaveCount(7);
  const registeel = page.getByRole('article', { name: 'Dynamax Registeel', exact: true });
  await expect(registeel).toContainText('Defender · S tier');
  await expect(registeel).toContainText('Lock-On / Metal Claw');
  await expect(registeel).toContainText('Max Guard');
  await expect(registeel).toContainText('depends on the boss');
  await expect(page.getByRole('article', { name: 'Dynamax Blissey', exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await noOverflow(page);
  await page.screenshot({ path: 'docs/screenshots/max-defenders-desktop.png' });
  await roles.getByRole('button', { name: 'All roles', exact: true }).click();
  const crown = page.getByRole('article', { name: 'Dynamax Dialga', exact: true });
  await expect(crown).toHaveCount(1);
  await expect(crown).toContainText('Attacker');
  await expect(crown).toContainText('Defender · A tier');
  await offlineReady(page);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'Top 50', exact: true }).click();
  await page.getByRole('button', { name: 'Max Battles', exact: true }).click();
  await page
    .getByRole('group', { name: 'Max Battle role' })
    .getByRole('button', { name: 'Healer', exact: true })
    .click();
  await expect(page.getByRole('article', { name: 'Dynamax Blissey', exact: true })).toContainText(
    'Healer · S tier',
  );
  await page.getByRole('button', { name: 'Assess', exact: true }).click();
  await search(page, 'Wailmer');
  await stable(page);
  await expect(
    page.getByRole('article', { name: 'Dynamax Wailord Max Battles', exact: true }),
  ).toContainText('Healer · A tier');
});

test('PvP useful paths include rank 100 and exclude rank 101 in every league', async ({ page }) => {
  await page.goto('/');
  const pointer = JSON.parse(await readFile(resolve('src/data/current.json'), 'utf8'));
  const catalog = JSON.parse(await readFile(resolve('public' + pointer.file), 'utf8')) as Catalog;
  for (const [key, league] of [
    ['GL', 'Great League'],
    ['UL', 'Ultra League'],
    ['ML', 'Master League'],
  ] as const) {
    for (const rank of [100, 101]) {
      const target = catalog.species.find(
        (p) => p.eligible[key] && p.rankings[key]?.rank === rank,
      )!;
      expect(target).toBeDefined();
      await search(page, target.name);
      if (await page.getByLabel('Form', { exact: true }).count())
        await page.getByLabel('Form', { exact: true }).selectOption(target.id);
      await stable(page);
      const card = page.getByRole('article', { name: target.name + ' ' + league, exact: true });
      if (rank === 100) {
        await expect(card).toBeVisible();
        await expect(card).toContainText('Species #100');
      } else await expect(card).toHaveCount(0);
    }
  }
  await page.getByRole('button', { name: 'Data', exact: true }).click();
  await expect(
    page.getByText('ranks 1–100 qualify in GL, UL and ML; rank 101 does not.', { exact: false }),
  ).toBeVisible();
});

test('new debut entries retain walking requirements and form-specific raid paths', async ({
  page,
}) => {
  await page.goto('/');
  await search(page, 'Bramblin');
  await stable(page);
  await page.getByText('Coverage & availability for Bramblin', { exact: true }).click();
  await expect(page.getByText('20 km', { exact: false }).first()).toBeVisible();
  await search(page, 'Sinistea');
  await page.getByLabel('Form', { exact: true }).selectOption('sinistea');
  await stable(page);
  if (!(await page.getByText('400 Candy', { exact: false }).first().isVisible())) {
    await page.getByText('Coverage & availability for Sinistea', { exact: true }).click();
  }
  await expect(page.getByText('400 Candy', { exact: false }).first()).toBeVisible();
  await page.getByLabel('Form', { exact: true }).selectOption('sinistea_antique');
  await stable(page);
  await expect(page.getByLabel('Form', { exact: true })).toHaveValue('sinistea_antique');
  await search(page, 'Minior');
  await page.getByLabel('Form', { exact: true }).selectOption('minior_core');
  await stable(page);
  await expect(page.getByLabel('Form', { exact: true })).toHaveValue('minior_core');
});

test('new Mega and sourced Max support roles appear along useful evolution paths', async ({
  page,
}) => {
  await page.goto('/');
  await search(page, 'Litwick');
  await stable(page);
  const mega = page.getByRole('article', { name: 'Chandelure (Mega) Raids', exact: true });
  await expect(mega).toBeVisible();
  await mega.getByText('Details & requirements', { exact: true }).click();
  await expect(mega).toContainText('Ominous Wind+');
  await expect(mega).toContainText('October 31, 2026');
  await search(page, 'Meltan');
  await stable(page);
  const max = page.getByRole('article', { name: 'Dynamax Melmetal Max Battles', exact: true });
  await expect(max).toContainText('Defender');
  await expect(max).toContainText('Healer');
  await max.getByText('Details & requirements', { exact: true }).click();
  await expect(max).toContainText('Thunder Shock');
});

test('Wild Area regional forms and Max debuts remain distinct in the app', async ({ page }) => {
  await page.goto('/');
  await search(page, 'Sliggoo');
  await page.getByLabel('Form', { exact: true }).selectOption('sliggoo_hisuian');
  await stable(page);
  await page.getByText('Coverage & availability for Sliggoo (Hisuian)', { exact: true }).click();
  await expect(page.locator('.coverage-details')).toContainText('100 Goomy Candy');
  await expect(page.locator('img[src$="/10241.png"]').first()).toBeVisible();
  await page.getByRole('button', { name: 'Top 50', exact: true }).click();
  await page.getByRole('button', { name: 'Max Battles', exact: true }).click();
  for (const name of ['Dynamax Dialga', 'Dynamax Palkia', 'Gigantamax Duraludon'])
    await expect(page.getByRole('article', { name, exact: true })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Gigantamax Melmetal', exact: true })).toHaveCount(
    0,
  );
});

test('scanning lives exclusively on Saved, preserves settings, and resumes interrupted queues across tab switches and reloads', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const pointer = JSON.parse(await readFile(resolve('src/data/current.json'), 'utf8'));
  const catalog = JSON.parse(await readFile(resolve('public' + pointer.file), 'utf8')) as Catalog;
  const duskull = catalog.species.find((p) => p.id === 'duskull')!;
  const calcDusk = (a: number, d: number, h: number, level: number) => {
    const m = catalog.cpm[(level - 1) * 2];
    const cp = Math.max(
      10,
      Math.floor(
        ((duskull.baseStats!.atk + a) *
          Math.sqrt(duskull.baseStats!.def + d) *
          Math.sqrt(duskull.baseStats!.hp + h) *
          m *
          m) /
          10,
      ),
    );
    const hp = Math.max(10, Math.floor((duskull.baseStats!.hp + h) * m));
    return { cp, hp };
  };

  let batchCall = 0;
  let globalIdx = 0;
  await page.route('**/api/scan-appraisal', async (route) => {
    batchCall++;
    const req = route.request().postDataJSON() as { frames: { id: string }[] };
    // Batch 1 (6 frames) succeeds; Batch 2 fails once; resumed Batch 3 succeeds!
    if (batchCall === 2) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'This model is currently experiencing high demand.' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        results: req.frames.map((frame) => {
          const idx = ++globalIdx;
          const stats = calcDusk(idx, 10, 12, 20);
          return {
            id: frame.id,
            readable: true,
            reason: null,
            speciesName: 'Duskull',
            formHints: [],
            attackIv: idx,
            defenseIv: 10,
            hpIv: 12,
            cp: stats.cp,
            hp: stats.hp,
            gender: 'unknown',
            isShadow: false,
            isShiny: false,
            isCostume: false,
            isTraded: false,
            isMaxBattle: false,
            isXxl: false,
            confidence: 'high',
            uncertainFields: [],
          };
        }),
      }),
    });
  });

  await page.goto('/');
  await stable(page);
  // Assess tab no longer embeds the scanner; custom general settings stay untouched by scans.
  await expect(page.getByText('Scan screenshot or recording')).toHaveCount(0);
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await page.getByLabel('Maximum level', { exact: true }).fill('40');
  await stable(page);

  await page.getByRole('button', { name: /Saved/ }).click();
  const samplePng = await readFile(resolve('public/icon-192.png'));
  await page.locator('.library-import-box input[type="file"]').setInputFiles(
    Array.from({ length: 7 }, (_, i) => ({
      name: `frame-${i + 1}.png`,
      mimeType: 'image/png',
      buffer: samplePng,
    })),
  );

  await expect(page.getByText('Frame preview (7 of 7 selected)', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Scan & add 7 frames to Library', exact: true }).click();

  // First 6 frames saved immediately; 7th frame remains queued after batch 2 failure
  await expect(page.locator('.saved-card')).toHaveCount(6);
  await expect(page.getByRole('alert')).toContainText('high demand');
  await expect(
    page.getByRole('button', { name: 'Resume scan (1 frame remaining)', exact: true }),
  ).toBeVisible();

  // Switch tabs and reload the browser: remaining frame #7 survives in IndexedDB!
  await page.getByRole('button', { name: 'Assess', exact: true }).click();
  await page.getByText('Level & comparison settings', { exact: true }).click();
  await expect(page.getByLabel('Maximum level', { exact: true })).toHaveValue('40');
  await page.reload();
  await page.getByRole('button', { name: /Saved/ }).click();

  await expect(page.locator('.saved-card')).toHaveCount(6);
  await expect(page.getByText('Restored 1 unscanned frame', { exact: false })).toBeVisible();
  await expect(page.locator('.scanner-thumb-tag')).toContainText('#7');

  // Resume finishes the remaining frame and clears the persisted scanQueue
  await page.getByRole('button', { name: 'Resume scan (1 frame remaining)', exact: true }).click();
  await expect(page.locator('.saved-card')).toHaveCount(7);
  await expect(page.locator('.scanner-thumb')).toHaveCount(0);

  const remainingQueue = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('pkm-eva-calculations', 3);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rec = await new Promise<{ value?: unknown } | undefined>((resolve, reject) => {
      const req = db.transaction('library').objectStore('library').get('scanQueue');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rec?.value ?? null;
  });
  expect(remainingQueue).toBeNull();

  await noOverflow(page);
  const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(a11y.violations).toEqual([]);
});

test('unified library imports scanned batches, ranks duplicates, fixes CP inline, and supports select-few or select-all bulk delete', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const pointer = JSON.parse(await readFile(resolve('src/data/current.json'), 'utf8'));
  const catalog = JSON.parse(await readFile(resolve('public' + pointer.file), 'utf8')) as Catalog;
  const duskull = catalog.species.find((p) => p.id === 'duskull')!;
  const mewtwo = catalog.species.find((p) => p.id === 'mewtwo')!;
  const calcCpHp = (
    sp: Catalog['species'][number],
    ivs: [number, number, number],
    level: number,
  ) => {
    const m = catalog.cpm[(level - 1) * 2];
    const cp = Math.max(
      10,
      Math.floor(
        ((sp.baseStats!.atk + ivs[0]) *
          Math.sqrt(sp.baseStats!.def + ivs[1]) *
          Math.sqrt(sp.baseStats!.hp + ivs[2]) *
          m *
          m) /
          10,
      ),
    );
    const hp = Math.max(10, Math.floor((sp.baseStats!.hp + ivs[2]) * m));
    return { cp, hp };
  };
  const duskGood = calcCpHp(duskull, [1, 12, 13], 25);
  const duskWeak = calcCpHp(duskull, [14, 1, 2], 22);
  const { cp: exactCp, hp: exactHp } = calcCpHp(mewtwo, [15, 14, 13], 40);

  let scanAttempts = 0;
  await page.route('**/api/scan-appraisal', async (route) => {
    scanAttempts++;
    if (scanAttempts === 1) {
      await route.fulfill({
        status: 429,
        headers: { 'Retry-After': '2' },
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Too many scan requests from this IP. Wait 2s.' }),
      });
      return;
    }
    const req = route.request().postDataJSON() as { frames: { id: string }[] };
    const readings = [
      {
        speciesName: 'Duskull',
        attackIv: 1,
        defenseIv: 12,
        hpIv: 13,
        cp: duskGood.cp,
        hp: duskGood.hp,
        uncertainFields: [],
      },
      {
        speciesName: 'Duskull',
        attackIv: 14,
        defenseIv: 1,
        hpIv: 2,
        cp: duskWeak.cp,
        hp: duskWeak.hp,
        uncertainFields: [],
      },
      {
        speciesName: 'Mewtwo',
        attackIv: 15,
        defenseIv: 13,
        hpIv: 13,
        cp: exactCp,
        hp: exactHp,
        uncertainFields: ['defenseIv'],
      },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        results: req.frames.map((frame, i) => ({
          id: frame.id,
          readable: true,
          reason: null,
          formHints: [],
          gender: 'unknown',
          isShadow: false,
          isShiny: false,
          isCostume: false,
          isTraded: false,
          isMaxBattle: false,
          confidence: 'high',
          ...readings[i % readings.length],
        })),
      }),
    });
  });

  await page.goto('/');
  await stable(page);
  await page.getByRole('button', { name: /Saved/ }).click();

  const samplePng = await readFile(resolve('public/icon-192.png'));
  await page.locator('.library-import-box input[type="file"]').setInputFiles([
    { name: 'duskull-good.png', mimeType: 'image/png', buffer: samplePng },
    { name: 'duskull-weak.png', mimeType: 'image/png', buffer: samplePng },
    { name: 'mewtwo-off1.png', mimeType: 'image/png', buffer: samplePng },
  ]);

  await expect(page.getByText('Frame preview (3 of 3 selected)', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Scan & add 3 frames to Library', exact: true }).click();

  await expect(page.locator('.saved-card')).toHaveCount(3);
  // Flagged-first default puts CP-mismatched Mewtwo right at the top for immediate review
  await expect(page.locator('.saved-card').first()).toContainText('Mewtwo');
  await page.locator('#library-sort').selectOption('species');
  await expect(page.locator('.saved-card').first()).toContainText('Duskull');
  await page.locator('#library-sort').selectOption('flagged');
  await expect(page.locator('.saved-card').first()).toContainText('Mewtwo');

  await expect(page.getByText('#1 ·', { exact: false })).toBeVisible();
  await expect(page.getByText('Outranked (', { exact: false })).toBeVisible();

  const mewtwoCard = page.locator('.saved-card', { hasText: 'Mewtwo' });
  await expect(mewtwoCard).toContainText('CP mismatch');
  await mewtwoCard.getByRole('button', { name: /15\/14\/13 · Lv 40/ }).click();
  await expect(mewtwoCard).toContainText('CP verified');
  await expect(mewtwoCard).toContainText(`CP ${exactCp.toLocaleString()}`);

  const storedRaw = await page.evaluate(async () => {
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
    return JSON.stringify(rec?.value ?? []);
  });
  expect(storedRaw).toContain('mewtwo');
  expect(storedRaw).not.toContain('data:image/');
  expect(await page.evaluate(() => localStorage.getItem('pkm-eva:saved'))).toBeNull();

  await expect(
    page.getByText('3 Pokémon stored only on this device', { exact: false }),
  ).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Back up (.json)', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^pkm-eva-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const backupPath = await download.path();
  expect(backupPath).toBeTruthy();
  const backupJson = await readFile(backupPath!, 'utf8');
  expect(backupJson).toContain('"app": "pkm-eva"');
  expect(backupJson).toContain('"count": 3');
  await expect(page.getByRole('region', { name: 'Local library backup' })).toContainText(
    '· 3 Pokémon.',
  );

  await page.getByLabel('Select Duskull (14/1/2)').check();
  await page.getByRole('button', { name: 'Delete selected (1)', exact: true }).click();
  await expect(page.locator('.saved-card')).toHaveCount(2);

  await page.getByRole('button', { name: 'Select all (2)', exact: true }).click();
  await page.getByRole('button', { name: 'Delete selected (2)', exact: true }).click();
  await expect(page.locator('.saved-card')).toHaveCount(0);
  await expect(page.getByText('A home for your keepers.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Load backup (.json)', exact: true }),
  ).toBeVisible();

  // Undo restores the accidentally deleted entries in one tap
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.saved-card')).toHaveCount(2);

  // Clear all again and reload from the downloaded local backup JSON on an empty library
  await page.getByRole('button', { name: 'Select all (2)', exact: true }).click();
  await page.getByRole('button', { name: 'Delete selected (2)', exact: true }).click();
  await expect(page.locator('.saved-card')).toHaveCount(0);

  await page.getByLabel('Load library backup JSON').setInputFiles({
    name: 'pkm-eva-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupJson, 'utf8'),
  });
  await expect(page.locator('.saved-card')).toHaveCount(3);
  await expect(page.locator('.saved-card', { hasText: 'Mewtwo' })).toContainText('CP verified');

  // Loading a backup onto a non-empty library offers Merge vs Replace cleanly
  await page.getByLabel('Load library backup JSON').setInputFiles({
    name: 'pkm-eva-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(backupJson, 'utf8'),
  });
  await expect(
    page.getByRole('button', { name: 'Merge with current (3)', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Replace current', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Merge with current (3)', exact: true }).click();
  await expect(page.locator('.saved-card')).toHaveCount(3);

  await noOverflow(page);
  const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(a11y.violations).toEqual([]);
});

test('URL hash routing supports deep links and browser Back/Forward navigation', async ({
  page,
}) => {
  await page.goto('/#assess/mewtwo');
  await expect(
    page
      .getByRole('heading', { name: /Coverage & availability/ })
      .or(page.getByText('Coverage & availability for Mewtwo')),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Top 50', exact: true }).click();
  await expect(page).toHaveURL(/#top$/);
  await expect(page.getByRole('heading', { name: /Top/ })).toBeVisible();

  await page.getByRole('button', { name: 'Data', exact: true }).click();
  await expect(page).toHaveURL(/#data$/);

  await page.goBack();
  await expect(page).toHaveURL(/#top$/);

  await page.goBack();
  await expect(page).toHaveURL(/#assess\/mewtwo$/);
  await expect(page.getByText('Coverage & availability for Mewtwo')).toBeVisible();
});

test('Library Keep XXL toggle excludes XXL from Outranked and Needs Fix supports inline fixes', async ({
  page,
}) => {
  const pointer = JSON.parse(await readFile(resolve('src/data/current.json'), 'utf8'));
  const catalog = JSON.parse(await readFile(resolve('public' + pointer.file), 'utf8')) as Catalog;
  const byId = new Map(catalog.species.map((s) => [s.id, s]));
  const calcCpHp = (speciesId: string, ivs: [number, number, number], level: number) => {
    const sp = byId.get(speciesId)!;
    const cpm = catalog.cpm[Math.round((level - 1) * 2)];
    const [a, d, h] = ivs;
    const cp = Math.max(
      10,
      Math.floor(
        ((sp.baseStats!.atk + a) *
          Math.sqrt(sp.baseStats!.def + d) *
          Math.sqrt(sp.baseStats!.hp + h) *
          cpm *
          cpm) /
          10,
      ),
    );
    const hp = Math.max(10, Math.floor((sp.baseStats!.hp + h) * cpm));
    return { cp, hp };
  };

  const duskXxlStats = calcCpHp('duskull', [1, 12, 13], 20);
  const duskWeakXxlStats = calcCpHp('duskull', [14, 1, 2], 20);
  const duskRegularStats = calcCpHp('duskull', [5, 10, 10], 20);
  const palkiaStats = calcCpHp('palkia', [15, 14, 15], 20);

  await page.route('**/api/scan-appraisal', async (route) => {
    const req = route.request().postDataJSON() as { frames: { id: string }[] };
    const readings = [
      {
        speciesName: 'Duskull',
        attackIv: 1,
        defenseIv: 12,
        hpIv: 13,
        cp: duskXxlStats.cp,
        hp: duskXxlStats.hp,
        isXxl: true,
        uncertainFields: [],
      },
      {
        speciesName: 'Duskull',
        attackIv: 5,
        defenseIv: 10,
        hpIv: 10,
        cp: duskRegularStats.cp,
        hp: duskRegularStats.hp,
        isXxl: false,
        uncertainFields: [],
      },
      {
        speciesName: 'Duskull',
        attackIv: 14,
        defenseIv: 1,
        hpIv: 2,
        cp: duskWeakXxlStats.cp,
        hp: duskWeakXxlStats.hp,
        isXxl: true,
        uncertainFields: [],
      },
      {
        // Covered CP on Hoopa (Unbound): flagged as CP uncertain -> Needs Fix
        speciesName: 'Hoopa',
        formHints: ['Unbound'],
        attackIv: 15,
        defenseIv: 15,
        hpIv: 14,
        cp: 35,
        hp: 139,
        isXxl: false,
        uncertainFields: ['cp'],
      },
      {
        // Misidentified species + CP mismatch with no nearby IV fix -> Needs Fix
        speciesName: 'Giratina',
        formHints: ['Origin'],
        attackIv: 15,
        defenseIv: 14,
        hpIv: 15,
        cp: palkiaStats.cp,
        hp: palkiaStats.hp,
        isXxl: false,
        uncertainFields: [],
      },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        results: req.frames.map((frame, i) => ({
          id: frame.id,
          readable: true,
          reason: null,
          formHints: [],
          gender: 'unknown',
          isShadow: false,
          isShiny: false,
          isCostume: false,
          isTraded: false,
          isMaxBattle: false,
          confidence: 'high',
          ...readings[i % readings.length],
        })),
      }),
    });
  });

  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/');
  await stable(page);
  await page.getByRole('button', { name: /Saved/ }).click();

  const samplePng = await readFile(resolve('public/icon-192.png'));
  await page.locator('.library-import-box input[type="file"]').setInputFiles([
    { name: 'dusk-xxl-good.png', mimeType: 'image/png', buffer: samplePng },
    { name: 'dusk-regular.png', mimeType: 'image/png', buffer: samplePng },
    { name: 'dusk-xxl-weak.png', mimeType: 'image/png', buffer: samplePng },
    { name: 'hoopa-covered.png', mimeType: 'image/png', buffer: samplePng },
    { name: 'palkia-wrong-species.png', mimeType: 'image/png', buffer: samplePng },
  ]);

  await page.getByRole('button', { name: 'Scan & add 5 frames to Library', exact: true }).click();
  await expect(page.locator('.saved-card')).toHaveCount(5);

  const filterBar = page.getByRole('group', { name: 'Filter library' });
  // With Keep XXL OFF, both the regular Duskull and weak XXL Duskull are Outranked by the strong XXL Duskull
  await expect(filterBar.getByRole('button', { name: /Outranked 2/ })).toBeVisible();
  await expect(filterBar.getByRole('button', { name: /Needs Fix 2/ })).toBeVisible();

  // Toggle "Keep XXL" ON: XXL copies are excluded from Outranked in both directions (tab hides at 0)
  const keepXxlToggle = page.getByRole('checkbox', { name: /Keep XXL/ });
  await keepXxlToggle.check();
  await expect(filterBar.getByRole('button', { name: /Outranked/ })).toHaveCount(0);

  // Open Needs Fix tab and fix both flagged entries inline
  await filterBar.getByRole('button', { name: /Needs Fix 2/ }).click();
  await expect(page.locator('.saved-card')).toHaveCount(2);

  // 1) Covered CP Hoopa: 1-tap "Keep IVs (clear CP warning)" resolves it immediately
  const hoopaCard = page.locator('.saved-card', { hasText: 'Hoopa' });
  await expect(hoopaCard).toContainText('CP uncertain');
  await hoopaCard.getByRole('button', { name: 'Keep IVs (clear CP warning)', exact: true }).click();
  await expect(filterBar.getByRole('button', { name: /Needs Fix 1/ })).toBeVisible();

  // 2) Mismatched Giratina -> enter Edit Mode, switch species to Palkia, edit tags (Shiny + XXL + Rare), Save changes
  const wrongCard = page.locator('.saved-card', { hasText: 'Giratina' });
  await wrongCard.getByRole('button', { name: 'Edit / Fix', exact: true }).click();
  const fixForm = wrongCard.locator('.library-fix-panel');
  await fixForm.getByLabel('Species / form').fill('Palkia');
  await fixForm.getByLabel('Choose matched species or form').selectOption('palkia');
  await fixForm.getByRole('checkbox', { name: 'Shiny', exact: true }).check();
  await fixForm.getByRole('checkbox', { name: 'XXL', exact: true }).check();
  await fixForm.getByRole('checkbox', { name: 'Rare', exact: true }).check();
  await noOverflow(page);
  const editA11y = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
    .analyze();
  expect(editA11y.violations).toEqual([]);
  await fixForm.getByRole('button', { name: 'Save changes', exact: true }).click();

  await expect(filterBar.getByRole('button', { name: /Needs Fix 0/ })).toBeVisible();
  await filterBar.getByRole('button', { name: /All 5/ }).click();

  const fixedPalkia = page.locator('.saved-card', { hasText: 'Palkia' });
  await expect(fixedPalkia).toContainText('CP verified');
  await expect(fixedPalkia).toContainText(`CP ${palkiaStats.cp.toLocaleString()}`);
  await expect(fixedPalkia).toContainText('Shiny');
  await expect(fixedPalkia).toContainText('XXL');
  await expect(fixedPalkia).toContainText('Rare');

  // Regular card can also enter Edit Mode to edit IV, CP, Shadow, and tags
  const regularDuskull = page.locator('.saved-card', { hasText: '5 / 10 / 10' });
  await regularDuskull.getByRole('button', { name: 'Edit', exact: true }).click();
  const regularForm = regularDuskull.locator('.library-fix-panel');
  await regularForm.getByRole('checkbox', { name: 'Shadow', exact: true }).check();
  await regularForm.getByRole('checkbox', { name: 'Costume', exact: true }).check();
  await regularForm.getByRole('button', { name: 'Save changes', exact: true }).click();
  const shadowDuskullCard = page.locator('.saved-card', {
    has: page.getByRole('heading', { name: 'Duskull (Shadow)', exact: true }),
  });
  await expect(shadowDuskullCard).toContainText('Costume');

  // Verify sorting by Pokémon # (Dex): Duskull (#355) -> Palkia (#484) -> Hoopa (#720)
  await page.locator('#library-sort').selectOption('dex');
  const dexOrderNumbers = await page.locator('.saved-card .library-dex-num').allTextContents();
  expect(dexOrderNumbers).toEqual(['#355', '#355', '#355', '#484', '#720']);

  // Verify sorting by Frame #: Frame #1 -> #2 -> #3 -> #4 -> #5
  await page.locator('#library-sort').selectOption('frame');
  const frameMetas = await page.locator('.saved-card .library-card-meta').allTextContents();
  expect(frameMetas[0]).toContain('Frame #1');
  expect(frameMetas[1]).toContain('Frame #2');
  expect(frameMetas[2]).toContain('Frame #3');
  expect(frameMetas[3]).toContain('Frame #4');
  expect(frameMetas[4]).toContain('Frame #5');

  await noOverflow(page);
  const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(a11y.violations).toEqual([]);
});
