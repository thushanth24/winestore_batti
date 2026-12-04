import { WINESTORE_RELEASE } from '@/lib/appRelease';

export type AppUpdateResult = 'up-to-date' | 'updating' | 'unsupported';

interface ReleaseManifest {
  release?: string;
}

async function getLatestRelease(): Promise<string> {
  const response = await fetch(`/version.json?checked=${Date.now()}`, {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error('The latest release could not be checked.');
  const manifest = await response.json() as ReleaseManifest;
  if (typeof manifest.release !== 'string') {
    throw new Error('The release information is invalid.');
  }
  return manifest.release;
}

function activateWorker(worker: ServiceWorker | null): void {
  if (!worker) return;
  if (worker.state === 'installed') {
    worker.postMessage({ type: 'SKIP_WAITING' });
    return;
  }
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed') worker.postMessage({ type: 'SKIP_WAITING' });
  });
}

export async function requestAppUpdate(): Promise<AppUpdateResult> {
  if (!('serviceWorker' in navigator)) return 'unsupported';
  if (!navigator.onLine) throw new Error('Connect to the internet and try again.');

  const latestRelease = await getLatestRelease();
  const registration =
    await navigator.serviceWorker.getRegistration('/') ||
    await navigator.serviceWorker.ready;

  await registration.update();
  const candidate = registration.waiting || registration.installing;
  activateWorker(candidate);

  if (candidate || latestRelease !== WINESTORE_RELEASE) {
    // controllerchange in main.tsx performs the normal reload after activation.
    // This fallback also covers a CDN race where version.json becomes visible
    // just before the new service worker file reaches the browser.
    window.setTimeout(() => window.location.reload(), 8_000);
    return 'updating';
  }

  return 'up-to-date';
}
