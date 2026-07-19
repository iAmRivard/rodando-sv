let enginePromise: Promise<{
  maplibregl: typeof import('maplibre-gl');
  Protocol: typeof import('pmtiles')['Protocol'];
}> | null = null;

export function warmMapEngine() {
  if (!enginePromise) {
    enginePromise = Promise.all([
      import('maplibre-gl'),
      import('pmtiles'),
      import('maplibre-gl/dist/maplibre-gl.css'),
    ])
      .then(([maplibregl, pmtiles]) => ({ maplibregl, Protocol: pmtiles.Protocol }))
      .catch((error: unknown) => {
        enginePromise = null;
        throw error;
      });
  }
  return enginePromise;
}

export function preloadMapWhenIdle(): () => void {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let idleId: number | undefined;
  const start = () => void warmMapEngine().catch(() => undefined);
  const idleWindow = window as Window & {
    requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number;
    cancelIdleCallback?: (handle: number) => void;
  };

  if (typeof idleWindow.requestIdleCallback === 'function') {
    idleId = idleWindow.requestIdleCallback(start, { timeout: 1_800 });
  } else {
    timeoutId = globalThis.setTimeout(start, 700);
  }

  return () => {
    if (idleId !== undefined) idleWindow.cancelIdleCallback?.(idleId);
    if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId);
  };
}
