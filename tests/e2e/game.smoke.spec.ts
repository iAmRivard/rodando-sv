import { expect, test, type BrowserContext, type Page } from '@playwright/test';

async function resetProfile(page: Page) {
  await page.addInitScript(() => localStorage.clear());
}

async function enterGame(
  page: Page,
  nickname: string,
  options: { customize?: boolean; roomCode?: string } = {},
): Promise<string> {
  await resetProfile(page);
  const path = options.roomCode ? `/?sala=${options.roomCode}` : '/';
  await page.goto(path);
  await expect(page.getByTestId('join-screen')).toBeVisible();
  if (options.roomCode) {
    await expect(page.getByTestId('requested-room')).toContainText(options.roomCode);
  }

  await page.getByLabel('Apodo').fill(nickname);
  if (options.customize) {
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
  await expect(page).toHaveURL(/[?&]sala=[A-HJ-NP-Z2-9]{8}/);
  const roomCode = new URL(page.url()).searchParams.get('sala');
  expect(roomCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  return roomCode!;
}

async function newPlayer(context: BrowserContext, nickname: string, roomCode: string) {
  const page = await context.newPage();
  await enterGame(page, nickname, { roomCode });
  return page;
}

function boxesOverlap(
  first: { x: number; y: number; width: number; height: number },
  second: { x: number; y: number; width: number; height: number },
): boolean {
  return first.x < second.x + second.width
    && first.x + first.width > second.x
    && first.y < second.y + second.height
    && first.y + first.height > second.y;
}

test('personalización, sala, presencia, señales y serie funcionan', async ({ browser, page }, testInfo) => {
  const suffix = `${testInfo.project.name}-${Date.now().toString(36)}`;
  const roomCode = await enterGame(page, `Maya-${suffix.slice(-8)}`, { customize: true });
  await expect(page.getByRole('button', { name: 'Invitar a la sala' })).toBeVisible();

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
    const secondPage = await newPlayer(secondContext, `Balam-${suffix.slice(-7)}`, roomCode);
    await expect(page.getByTestId('player-count')).toContainText('2/12');
    await expect(secondPage.getByTestId('player-count')).toContainText('2/12');
    await expect(page.locator('[data-remote-player]')).toHaveCount(1);

    await page.keyboard.press('1');
    await expect(secondPage.locator('.player-marker__bubble').filter({ hasText: '¡Hola!' })).toBeVisible();

    if (testInfo.project.name.includes('mobile')) {
      await page.setViewportSize({ width: 915, height: 412 });
      const joystick = page.locator('.joystick');
      await expect(joystick).toBeVisible();
      await expect(page.getByRole('button', { name: 'Freno' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Centrar cámara' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Tocar bocina' })).toBeVisible();
      const brake = page.getByRole('button', { name: 'Freno' });
      const recenter = page.getByRole('button', { name: 'Centrar cámara' });
      const messages = page.getByRole('button', { name: 'Abrir señales rápidas' });
      const controlBoxes = await Promise.all([
        joystick.boundingBox(),
        brake.boundingBox(),
        messages.boundingBox(),
        recenter.boundingBox(),
      ]);
      expect(controlBoxes.every(Boolean)).toBe(true);
      const viewport = page.viewportSize();
      expect(viewport).not.toBeNull();
      for (const box of controlBoxes) {
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
      }
      for (let first = 0; first < controlBoxes.length; first += 1) {
        for (let second = first + 1; second < controlBoxes.length; second += 1) {
          expect(boxesOverlap(controlBoxes[first]!, controlBoxes[second]!)).toBe(false);
        }
      }
      const raceBox = await page.getByTestId('race-panel').boundingBox();
      expect(raceBox).not.toBeNull();
      expect(boxesOverlap(raceBox!, controlBoxes[0]!)).toBe(false);

      await messages.click();
      await expect(page.getByTestId('quick-message-menu')).toBeVisible();
      await page.getByRole('button', { name: 'Cerrar señales' }).click();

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
    const secondJoin = secondPage.getByTestId('race-join');
    await expect(joinRace).toBeVisible();
    await expect(secondJoin).toBeVisible();
    await Promise.all([joinRace.click(), secondJoin.click()]);
    await expect(page.getByTestId('race-panel')).toHaveAttribute('data-race-state', /countdown|running/);
    await expect(page.getByTestId('race-leave')).toBeVisible();
    await expect(secondPage.getByTestId('race-leave')).toBeVisible();
  } finally {
    await secondContext.close();
  }
});

test('una invitación vencida conserva la salida a sala pública', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.includes('mobile'), 'El comportamiento de red es común a ambos layouts.');
  await resetProfile(page);
  await page.goto('/?sala=ZZZZZZZZ');
  await page.getByLabel('Apodo').fill('Visitante');
  await page.getByRole('button', { name: 'Jugar', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Sala no disponible' })).toBeVisible();
  await page.waitForTimeout(10_500);
  await expect(page.getByRole('heading', { name: 'Sala no disponible' })).toBeVisible();
  await page.getByRole('button', { name: 'Entrar a otra sala pública' }).click();

  await expect
    .poll(() => new URL(page.url()).searchParams.get('sala'))
    .not.toBe('ZZZZZZZZ');
  await expect(page).toHaveURL(/[?&]sala=[A-HJ-NP-Z2-9]{8}/);
  await expect(page.getByTestId('player-count')).toContainText('1/12');
});
