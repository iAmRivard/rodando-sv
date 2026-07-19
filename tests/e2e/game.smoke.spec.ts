import { expect, test, type BrowserContext, type Page } from '@playwright/test';

async function resetProfile(page: Page) {
  await page.addInitScript(() => localStorage.clear());
}

async function enterGame(page: Page, nickname: string, customize = false) {
  await resetProfile(page);
  await page.goto('/');
  await expect(page.getByTestId('join-screen')).toBeVisible();

  await page.getByLabel('Apodo').fill(nickname);
  if (customize) {
    const body = page.getByRole('radio', { name: 'Volcán GT' });
    const color = page.getByRole('radio', { name: 'Color magma' });
    await page.locator('label.body-option').filter({ has: body }).click();
    await page.locator('label.color-option').filter({ has: color }).click();
    await expect(body).toBeChecked();
    await expect(color).toBeChecked();
  }
  await page.getByRole('button', { name: 'Jugar', exact: true }).click();

  await expect(page.getByTestId('game-screen')).toBeVisible();
  await expect(page.getByTestId('map-container')).toBeVisible();
  await expect(page.locator('.maplibregl-canvas')).toBeVisible();
  await expect(page.getByText('© OpenStreetMap contributors')).toBeVisible();
}

async function newPlayer(context: BrowserContext, nickname: string) {
  const page = await context.newPage();
  await enterGame(page, nickname);
  return page;
}

test('personalización, mapa, presencia y sprint funcionan', async ({ browser, page }, testInfo) => {
  const suffix = `${testInfo.project.name}-${Date.now().toString(36)}`;
  await enterGame(page, `Maya-${suffix.slice(-8)}`, true);

  const secondContext = await browser.newContext(
    testInfo.project.name.includes('mobile')
      ? {
          viewport: { width: 412, height: 915 },
          deviceScaleFactor: 2.625,
          hasTouch: true,
          isMobile: true,
        }
      : { viewport: { width: 1280, height: 800 } },
  );

  try {
    const secondPage = await newPlayer(secondContext, `Balam-${suffix.slice(-7)}`);
    await expect(page.getByTestId('player-count')).toContainText('2');
    await expect(secondPage.getByTestId('player-count')).toContainText('2');
    await expect(page.locator('[data-remote-player]')).toHaveCount(1);

    if (testInfo.project.name.includes('mobile')) {
      await page.setViewportSize({ width: 915, height: 412 });
      const joystick = page.locator('.joystick');
      await expect(joystick).toBeVisible();
      await expect(page.getByRole('button', { name: 'Freno' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Centrar cámara' })).toBeVisible();

      const box = await joystick.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + 12, { steps: 5 });
      await page.waitForTimeout(550);
      await page.mouse.up();
    } else {
      await page.keyboard.down('w');
      await page.waitForTimeout(550);
      await page.keyboard.up('w');
    }
    await expect
      .poll(async () => Number(await page.locator('.speed-readout__value').textContent()))
      .toBeGreaterThan(0);

    await expect(page.getByTestId('race-panel')).toBeVisible();
    const joinRace = page.getByTestId('race-join');
    await expect(joinRace).toBeVisible();
    await joinRace.click();
    await expect(page.getByTestId('race-panel')).toHaveAttribute(
      'data-race-state',
      /countdown|running/,
    );

    const secondJoin = secondPage.getByTestId('race-join');
    await expect(secondJoin).toBeVisible();
    await secondJoin.click();
    await expect(secondPage.getByTestId('race-panel')).toHaveAttribute(
      'data-race-state',
      /countdown|running/,
    );
  } finally {
    await secondContext.close();
  }
});
