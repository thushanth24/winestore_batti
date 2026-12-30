let fullscreenRequest: Promise<void> | undefined;
let appEnteredFullscreen = false;

export function enterAppFullscreen(): void {
  if (fullscreenRequest || document.fullscreenElement || !document.fullscreenEnabled) return;

  // Start in the sign-in gesture, since the network request can outlast browser activation.
  fullscreenRequest = document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    .then(() => {
      appEnteredFullscreen = true;
    }, () => undefined)
    .finally(() => {
      fullscreenRequest = undefined;
    });
}

export async function exitAppFullscreen(): Promise<void> {
  await fullscreenRequest;
  if (!appEnteredFullscreen) return;

  appEnteredFullscreen = false;
  if (document.fullscreenElement === document.documentElement) {
    await document.exitFullscreen().catch(() => undefined);
  }
}
