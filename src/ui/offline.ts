if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Fails harmlessly behind a self-signed certificate; offline use needs a real one.
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
