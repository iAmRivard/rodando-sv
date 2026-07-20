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
    await expect(page.getByTestId('requested-room')).toBeVisible();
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
  await page.getByRole('button', { name: 'Salir a rodar', exact: true }).click();

  await expect(page.getByTestId('game-screen')).toBeVisible();
  await expect(page.getByText('Nuevo manejo: tus récords empiezan de nuevo')).toBeVisible();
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

async function expectExplorationPanelsDoNotOverlap(page: Page) {
  await expect.poll(async () => {
    const [raceBox, freeRoamBox] = await Promise.all([
      page.getByTestId('race-panel').boundingBox(),
      page.getByTestId('free-roam-hud').boundingBox(),
    ]);
    if (!raceBox || !freeRoamBox) return true;
    return boxesOverlap(raceBox, freeRoamBox);
  }).toBe(false);
}

interface LocalPosition {
  longitude: number;
  latitude: number;
}

async function readLocalPosition(page: Page): Promise<LocalPosition> {
  return page.locator('.player-marker--local').evaluate((element) => ({
    longitude: Number((element as HTMLElement).dataset.longitude),
    latitude: Number((element as HTMLElement).dataset.latitude),
  }));
}

async function driveJoystick(
  page: Page,
  direction: { x: number; y: number },
  holdMs = 650,
  coastMs = 0,
): Promise<{ before: LocalPosition; after: LocalPosition; coast: LocalPosition }> {
  const joystick = page.locator('.joystick');
  const box = await joystick.boundingBox();
  expect(box).not.toBeNull();
  const centerX = box!.x + box!.width / 2;
  const centerY = box!.y + box!.height / 2;
  const radius = Math.min(box!.width, box!.height) * 0.38;
  const before = await readLocalPosition(page);
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(
    centerX + direction.x * radius,
    centerY + direction.y * radius,
    { steps: 5 },
  );
  await page.waitForTimeout(holdMs);
  const after = await readLocalPosition(page);
  await page.mouse.up();
  if (coastMs > 0) await page.waitForTimeout(coastMs);
  const coast = await readLocalPosition(page);
  return { before, after, coast };
}

test('personalización, Racha SV, presencia, señales y serie funcionan', async ({ browser, page }, testInfo) => {
  test.setTimeout(70_000);
  const suffix = `${testInfo.project.name}-${Date.now().toString(36)}`;
  const roomCode = await enterGame(page, `Maya-${suffix.slice(-8)}`, { customize: true });
  await expect(page.getByRole('button', { name: 'Invitar al paseo' })).toBeVisible();
  await expect(page.getByTestId('free-roam-hud')).toBeVisible();
  await expect(page.getByTestId('free-roam-onboarding')).toBeVisible();
  const map = page.getByTestId('map-container');
  await expect(map).toHaveAttribute('data-free-roam-visible', 'true');
  await expect.poll(async () => Number(await map.getAttribute('data-free-roam-pickup-count')))
    .toBeGreaterThan(0);
  await page.getByTestId('free-roam-onboarding').getByRole('button', { name: 'Entendido' }).click();
  if (testInfo.project.name.includes('mobile')) {
    for (const width of [412, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await page.getByRole('button', { name: /Carreras/ }).click();
      await expect(page.locator('#race-panel-content')).toBeVisible();
      await expectExplorationPanelsDoNotOverlap(page);

      await page.getByTestId('free-roam-toggle').click();
      await expect(page.getByTestId('free-roam-ranking')).toBeVisible();
      await expect(page.locator('#race-panel-content')).toBeHidden();
      await expectExplorationPanelsDoNotOverlap(page);
      await page.getByTestId('free-roam-toggle').click();
    }
  } else {
    await page.getByTestId('free-roam-toggle').click();
    await expect(page.getByTestId('free-roam-ranking')).toBeVisible();
    await page.getByTestId('free-roam-toggle').click();
  }
  await expect(page.getByTestId('free-roam-ranking')).toBeHidden();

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
    await expect(page.getByTestId('player-count')).toContainText('2 rodando');
    await expect(secondPage.getByTestId('player-count')).toContainText('2 rodando');
    await expect(page.locator('[data-remote-player][data-actor-type="human"]')).toHaveCount(1);
    await expect(page.locator('[data-actor-type="guide"]')).toHaveCount(0);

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

      const west = await driveJoystick(page, { x: -1, y: 0 }, 100, 180);
      expect(west.after.longitude).toBeLessThan(west.before.longitude);
      expect(west.coast.longitude).toBeLessThan(west.after.longitude);
      const east = await driveJoystick(page, { x: 1, y: 0 });
      expect(east.after.longitude).toBeGreaterThan(east.before.longitude);
      const north = await driveJoystick(page, { x: 0, y: -1 });
      expect(north.after.latitude).toBeGreaterThan(north.before.latitude);
      const south = await driveJoystick(page, { x: 0, y: 1 });
      expect(south.after.latitude).toBeLessThan(south.before.latitude);

      const speedBeforeBrake = Number(await page.locator('.speed-readout__value').textContent());
      const brakeBox = await brake.boundingBox();
      await page.mouse.move(
        brakeBox!.x + brakeBox!.width / 2,
        brakeBox!.y + brakeBox!.height / 2,
      );
      await page.mouse.down();
      await page.waitForTimeout(350);
      const speedAfterBrake = Number(await page.locator('.speed-readout__value').textContent());
      await page.mouse.up();
      expect(speedAfterBrake).toBeLessThan(speedBeforeBrake);
    } else {
      await page.keyboard.down('w');
      await page.waitForTimeout(550);
      await page.keyboard.up('w');
    }
    await expect
      .poll(async () => Number(await page.locator('.speed-readout__value').textContent()))
      .toBeGreaterThan(0);

    await expect(page.getByTestId('race-panel')).toBeVisible();
    await page.getByRole('button', { name: /Carreras/ }).click();
    await secondPage.getByRole('button', { name: /Carreras/ }).click();
    const joinRace = page.getByTestId('race-join');
    const secondJoin = secondPage.getByTestId('race-join');
    await expect(joinRace).toBeVisible();
    await expect(secondJoin).toBeVisible();
    await Promise.all([joinRace.click(), secondJoin.click()]);
    await expect(page.getByTestId('race-panel')).toHaveAttribute('data-race-state', /countdown|running/);
    await expect(page.getByTestId('race-leave')).toBeVisible();
    await expect(secondPage.getByTestId('race-leave')).toBeVisible();
    await expect(map).toHaveAttribute('data-free-roam-visible', 'false');
    await expect(page.getByTestId('free-roam-hud')).toBeHidden();

    // The shared grid guarantees proximity; random exploration spawns can be 270 m apart.
    await page.keyboard.press('1');
    await expect(
      secondPage
        .locator('[data-remote-player][data-actor-type="human"] .player-marker__bubble')
        .filter({ hasText: '¡Hola!' }),
    ).toBeVisible();

    await expect(page.getByTestId('race-panel')).toHaveAttribute('data-race-state', 'running');

    const checkpoint = page.getByTestId('race-panel');
    if (testInfo.project.name.includes('mobile')) {
      const joystickBox = await page.locator('.joystick').boundingBox();
      const centerX = joystickBox!.x + joystickBox!.width / 2;
      const centerY = joystickBox!.y + joystickBox!.height / 2;
      const radius = Math.min(joystickBox!.width, joystickBox!.height) * 0.38;
      await page.mouse.move(centerX, centerY);
      await page.mouse.down();
      await page.mouse.move(centerX + radius, centerY + radius * 0.05, { steps: 5 });
      try {
        await expect(checkpoint).toContainText('Puertas 2/6', { timeout: 14_000 });
      } finally {
        await page.mouse.up();
      }
    } else {
      await page.keyboard.down('w');
      try {
        await expect(checkpoint).toContainText('Puertas 2/6', { timeout: 14_000 });
      } finally {
        await page.keyboard.up('w');
      }
    }
  } finally {
    await secondContext.close();
  }
});

test('una invitación vencida conserva la salida a sala pública', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name.includes('mobile'), 'El comportamiento de red es común a ambos layouts.');
  await resetProfile(page);
  await page.goto('/?sala=ZZZZZZZZ');
  await page.getByLabel('Apodo').fill('Visitante');
  await page.getByRole('button', { name: 'Salir a rodar', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Paseo no disponible' })).toBeVisible();
  await page.waitForTimeout(10_500);
  await expect(page.getByRole('heading', { name: 'Paseo no disponible' })).toBeVisible();
  await page.getByRole('button', { name: /Entrar a otro paseo/ }).click();

  await expect
    .poll(() => new URL(page.url()).searchParams.get('sala'))
    .not.toBe('ZZZZZZZZ');
  await expect(page).toHaveURL(/[?&]sala=[A-HJ-NP-Z2-9]{8}/);
  await expect(page.getByTestId('player-count')).toContainText('1 rodando');
});

test('@free-roam-off el paseo sigue operativo con Racha desactivada', async ({ page }) => {
  test.skip(
    process.env.FREE_ROAM_EXPECT_DISABLED !== 'true',
    'El runner ejecuta este caso en un servidor aislado con la bandera apagada.',
  );
  test.setTimeout(30_000);
  await enterGame(page, 'SinRacha');

  const map = page.getByTestId('map-container');
  await expect(map).toHaveAttribute('data-free-roam-visible', 'false');
  await expect(map).toHaveAttribute('data-free-roam-pickup-count', '0');
  await expect(page.getByTestId('free-roam-hud')).toBeHidden();
  await expect(page.getByTestId('free-roam-onboarding')).toBeHidden();

  await expect(page.locator('.joystick')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Freno' })).toBeVisible();
  const east = await driveJoystick(page, { x: 1, y: 0 });
  expect(east.after.longitude).toBeGreaterThan(east.before.longitude);

  await page.getByRole('button', { name: /Carreras/ }).click();
  const joinRace = page.getByTestId('race-join');
  await expect(joinRace).toBeVisible();
  await joinRace.click();
  await expect(page.getByTestId('race-panel')).toHaveAttribute(
    'data-race-state',
    /countdown|running/,
  );
  await expect(page.getByTestId('race-leave')).toBeVisible();
});
