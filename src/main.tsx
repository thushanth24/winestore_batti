import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'

// The PWA serves the current page from its precache while it checks for a new
// worker in the background. Reload once when that worker takes control so a
// normal refresh never leaves the till running the previous deployment.
if ('serviceWorker' in navigator) {
  const wasControlled = navigator.serviceWorker.controller !== null;
  let reloadingForUpdate = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!wasControlled || reloadingForUpdate) return;
    reloadingForUpdate = true;
    window.location.reload();
  });

  const checkForUpdate = async () => {
    try {
      const registration = await navigator.serviceWorker.getRegistration('/');
      if (registration) await registration.update();
    } catch {
      // Offline and captive-portal failures are expected at a till. The next
      // visibility, online, or interval check will retry without interrupting.
    }
  };

  window.addEventListener('load', () => {
    void checkForUpdate();
    window.setInterval(() => void checkForUpdate(), 5 * 60 * 1000);
  });

  window.addEventListener('online', () => void checkForUpdate());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  });
}

createRoot(document.getElementById("root")!).render(<App />);
