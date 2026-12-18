/*
 * After Hello — ads (Play flavor only; the FOSS build drops this file).
 *
 * Talks to the @capacitor-community/admob plugin when the app runs inside
 * Capacitor. In a plain browser there is no plugin, so available() is false
 * and the app simply hides the "watch an ad" option.
 *
 * The reward itself is granted by our proxy, not here: AdMob calls the proxy
 * with a signed server-side verification (SSV) callback carrying the install
 * ID as user_id. This file only shows the ad and reports whether it finished.
 */
(function (root) {
  'use strict';
  const NFW = (root.NFW = root.NFW || {});

  function plugin() {
    const cap = root.Capacitor;
    return cap && cap.Plugins && cap.Plugins.AdMob ? cap.Plugins.AdMob : null;
  }

  // initialize -> Google consent (UMP) check -> consent form if required.
  // Resolves canRequestAds; nothing loads an ad until that is true.
  let initialized = null;
  function init(AdMob) {
    if (!initialized) {
      initialized = (async () => {
        await AdMob.initialize({});
        let canRequestAds = true;
        if (typeof AdMob.requestConsentInfo === 'function') {
          let info = await AdMob.requestConsentInfo();
          if (info && info.isConsentFormAvailable && info.status === 'REQUIRED') {
            info = await AdMob.showConsentForm();
          }
          if (info && info.canRequestAds === false) canRequestAds = false;
        }
        return { canRequestAds };
      })().catch((err) => {
        initialized = null;
        throw err;
      });
    }
    return initialized;
  }

  /**
   * Bottom banner. The native banner draws over the web view, so the page
   * reserves its height (--ad-height) and follows the banner's real size.
   */
  async function showBanner({ adUnitId, onSize }) {
    const AdMob = plugin();
    if (!AdMob || !adUnitId) return false;
    try {
      const { canRequestAds } = await init(AdMob);
      if (!canRequestAds) return false;
      if (typeof AdMob.addListener === 'function' && onSize) {
        await AdMob.addListener('bannerAdSizeChanged', (size) => onSize(size && size.height));
        await AdMob.addListener('bannerAdFailedToLoad', () => onSize(0));
      }
      await AdMob.showBanner({ adId: adUnitId, adSize: 'ADAPTIVE_BANNER', position: 'BOTTOM_CENTER', margin: 0 });
      return true;
    } catch (_) {
      if (onSize) onSize(0);
      return false;
    }
  }

  /**
   * Show one rewarded ad. Resolves { rewarded: true } only when AdMob reports
   * the user earned the reward; closing the ad early gives { rewarded: false }.
   */
  async function showRewarded({ adUnitId, userId }) {
    const AdMob = plugin();
    if (!AdMob) throw Object.assign(new Error('Ads are not available on this device.'), { code: 'ads_unavailable' });
    const { canRequestAds } = await init(AdMob);
    if (!canRequestAds) throw Object.assign(new Error('Ads are turned off by your privacy choices.'), { code: 'ads_unavailable' });

    let earned = false;
    const handles = [];
    const listen = async (event, fn) => {
      if (typeof AdMob.addListener === 'function') handles.push(await AdMob.addListener(event, fn));
    };
    try {
      await listen('onRewardedVideoAdReward', () => { earned = true; });
      await AdMob.prepareRewardVideoAd({ adId: adUnitId, ssv: { userId } });
      const item = await AdMob.showRewardVideoAd();
      if (item && (item.amount > 0 || item.type)) earned = true;
      return { rewarded: earned };
    } catch (err) {
      if (earned) return { rewarded: true };
      throw Object.assign(new Error('No ad is available right now. Try again in a little while.'), { code: 'ad_failed', cause: err });
    } finally {
      handles.forEach((h) => { try { h.remove(); } catch (_) { /* already gone */ } });
    }
  }

  NFW.ads = Object.freeze({
    available: () => !!plugin(),
    showBanner,
    showRewarded,
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
