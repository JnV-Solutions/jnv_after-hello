/* Play flavor: Claude Haiku 5.5 through the JnV proxy. 25 free messages a month,
 * plus 25 per rewarded ad (verified by the proxy).
 * Ad unit IDs live in flavors/play/admob.json. */
window.NFW_CONFIG = Object.freeze({
  flavor: 'play',
  appVersion: '1.1.5',
  connectCharLimit: 200,
  privacyUrl: 'https://jnvsolutions.com/apps/after-hello/privacy.html',
  proxy: Object.freeze({ baseUrl: 'https://api.jnvsolutions.com/networking/v1' }),
  showAds: true,
  // Filled in by scripts/build.mjs from flavors/play/admob.json: Google's test
  // ad units for everyday builds, your real ones only with --release.
  admob: __ADMOB__,
});
