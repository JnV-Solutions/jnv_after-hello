/* After Hello — UI. Depends on config.js, prompt.js, storage.js, providers.js. */
(function () {
  'use strict';
  const config = window.NFW_CONFIG;
  const { prompt: P, storage: S, providers: PV } = window.NFW;
  const isPlay = config.flavor === 'play';
  const charLimit = config.connectCharLimit || P.DEFAULT_CONNECT_LIMIT;
  const $ = (id) => document.getElementById(id);

  const PLACEHOLDERS = {
    'sender-points': [
      'e.g. Solutions architect, 15 years in enterprise IT',
      'e.g. Focus on cloud and Kubernetes',
      'e.g. Open to consulting work',
      'e.g. Based in Chicago',
      'e.g. MBA, ex-startup founder',
    ],
    topics: [
      'e.g. Their cloud migration plans',
      'e.g. They are hiring a platform team',
      'e.g. A podcast they recommended',
      'e.g. A possible consulting project',
      'e.g. An intro to their CTO',
    ],
  };

  const state = S.load(config.flavor);
  const installId = isPlay ? S.installId() : null;
  let inFlight = null;
  let lastResult = null;

  // ------------------------------------------------------------ persistence

  let saveTimer = null;
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => S.save(state), 300);
  }
  function flushSave() {
    clearTimeout(saveTimer);
    S.save(state);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
  window.addEventListener('pagehide', flushSave);

  // ---------------------------------------------------------- point editors

  const lists = { 'sender-points': () => state.profile.points, topics: () => state.draft.topics };

  function renderPoints(listId) {
    const listEl = $(listId);
    const values = lists[listId]();
    const label = listEl.dataset.label;
    const items = values.map((val, i) => {
      const li = document.createElement('li');
      const input = document.createElement('input');
      input.type = 'text';
      input.value = val;
      input.maxLength = P.LIMITS.point;
      input.placeholder = PLACEHOLDERS[listId][i] || '';
      input.setAttribute('aria-label', `${label} ${i + 1}`);
      input.enterKeyHint = 'next';
      input.addEventListener('input', () => {
        values[i] = input.value;
        clearInvalid(input);
        onDataChange();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        const next = listEl.querySelectorAll('input')[i + 1];
        if (next) next.focus();
        else if (input.value.trim() && values.length < P.LIMITS.maxPoints) addPoint(listId);
      });
      li.append(input);
      if (values.length > 1) {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'remove-btn';
        rm.textContent = '×';
        rm.setAttribute('aria-label', `Remove ${label.toLowerCase()} ${i + 1}`);
        rm.addEventListener('click', () => {
          values.splice(i, 1);
          renderPoints(listId);
          onDataChange();
          const inputs = listEl.querySelectorAll('input');
          inputs[Math.min(i, inputs.length - 1)].focus();
        });
        li.append(rm);
      }
      return li;
    });
    listEl.replaceChildren(...items);
    document.querySelector(`[data-add="${listId}"]`).hidden = values.length >= P.LIMITS.maxPoints;
  }

  function addPoint(listId) {
    const values = lists[listId]();
    if (values.length >= P.LIMITS.maxPoints) return;
    values.push('');
    renderPoints(listId);
    onDataChange();
    const inputs = $(listId).querySelectorAll('input');
    inputs[inputs.length - 1].focus();
  }

  document.querySelectorAll('[data-add]').forEach((btn) => {
    btn.addEventListener('click', () => addPoint(btn.dataset.add));
  });

  // ------------------------------------------------------- simple bindings

  function bindText(id, get, set) {
    const el = $(id);
    el.value = get();
    el.addEventListener('input', () => {
      set(el.value);
      clearInvalid(el);
      onDataChange();
    });
  }
  bindText('sender-name', () => state.profile.name, (v) => { state.profile.name = v; });
  bindText('first-name', () => state.draft.firstName, (v) => { state.draft.firstName = v; });
  bindText('last-name', () => state.draft.lastName, (v) => { state.draft.lastName = v; });
  bindText('event', () => state.draft.event, (v) => { state.draft.event = v; });

  function bindRadios(name, key, fallback) {
    const radios = document.querySelectorAll(`input[name="${name}"]`);
    const valid = Array.from(radios, (r) => r.value);
    if (!valid.includes(state.draft[key])) state.draft[key] = fallback;
    radios.forEach((r) => {
      r.checked = r.value === state.draft[key];
      r.addEventListener('change', () => {
        if (r.checked) {
          state.draft[key] = r.value;
          onDataChange();
        }
      });
    });
  }
  bindRadios('format', 'format', 'linkedin');
  bindRadios('tone', 'tone', 'friendly');
  $('connect-desc').textContent = `${charLimit} characters max`;

  function onDataChange() {
    updateProfileSummary();
    hideFormError();
    scheduleSave();
  }

  function updateProfileSummary() {
    const n = state.profile.points.filter((p) => p.trim()).length;
    const name = state.profile.name.trim();
    $('profile-summary').textContent = name || n
      ? `${name || 'No name'} · ${n} point${n === 1 ? '' : 's'}`
      : 'Add your name and background';
  }

  // ------------------------------------------------------------ new contact

  $('new-contact').addEventListener('click', () => {
    const previous = JSON.parse(JSON.stringify(state.draft));
    Object.assign(state.draft, { firstName: '', lastName: '', event: '', topics: ['', '', ''] });
    syncDraftFields();
    $('result').hidden = true;
    lastResult = null;
    flushSave();
    $('first-name').focus();
    toast('Cleared for a new contact.', 'Undo', () => {
      Object.assign(state.draft, previous);
      syncDraftFields();
      flushSave();
    });
  });

  function syncDraftFields() {
    $('first-name').value = state.draft.firstName;
    $('last-name').value = state.draft.lastName;
    $('event').value = state.draft.event;
    renderPoints('topics');
  }

  // -------------------------------------------------------- errors + toasts

  const FIELD_TARGETS = {
    firstName: () => $('first-name'),
    event: () => $('event'),
    topics: () => $('topics').querySelector('input'),
  };

  function showFieldErrors(errors) {
    errors.forEach((e) => {
      const el = FIELD_TARGETS[e.field] && FIELD_TARGETS[e.field]();
      if (el) el.setAttribute('aria-invalid', 'true');
    });
    showFormError(errors.map((e) => e.message).join(' '));
    const first = errors.map((e) => FIELD_TARGETS[e.field] && FIELD_TARGETS[e.field]()).find(Boolean);
    if (first) first.focus();
  }
  function clearInvalid(el) { el.removeAttribute('aria-invalid'); }
  function showFormError(msg) {
    const el = $('form-error');
    el.textContent = msg;
    el.hidden = false;
  }
  function hideFormError() { $('form-error').hidden = true; }

  let toastTimer = null;
  function toast(message, actionLabel, onAction) {
    const el = $('toast');
    const action = $('toast-action');
    $('toast-text').textContent = message;
    action.hidden = !actionLabel;
    action.textContent = actionLabel || '';
    action.onclick = actionLabel ? () => { el.hidden = true; onAction(); } : null;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, actionLabel ? 6000 : 2500);
  }

  // -------------------------------------------------------------- generate

  function collectInput() {
    return {
      format: state.draft.format,
      tone: state.draft.tone,
      sender: { name: state.profile.name, points: state.profile.points },
      recipient: { firstName: state.draft.firstName, lastName: state.draft.lastName },
      event: state.draft.event,
      topics: state.draft.topics,
    };
  }

  function providerSettings() {
    return Object.assign({}, state.provider, { apiKey: S.secret.get() });
  }

  function setBusy(busy) {
    const btn = $('generate');
    btn.disabled = busy;
    btn.setAttribute('aria-busy', String(busy));
    btn.querySelector('.btn-label').textContent = busy ? 'Writing…' : 'Write message';
    $('regenerate').disabled = busy;
  }

  async function generate() {
    if (inFlight) return;
    hideFormError();
    const v = P.validate(collectInput());
    if (!v.ok) {
      showFieldErrors(v.errors);
      return;
    }
    if (!isPlay && !PV.isConfigured(providerSettings())) {
      showFormError('Set up your AI provider first.');
      openSettings();
      return;
    }

    setBusy(true);
    inFlight = new AbortController();
    try {
      const provider = PV.create(config, providerSettings(), { installId });
      const result = await provider.generate(v.data, { signal: inFlight.signal, charLimit });
      showResult(result);
      if (result.quota) renderQuota(result.quota);
    } catch (err) {
      if (err.code === 'aborted') return;
      if (err.quota) renderQuota(err.quota);
      if (err.code === 'quota_exceeded' && !$('reward-box').hidden) {
        $('watch-ad').focus(); // the reward box already explains it
        return;
      }
      showFormError(err.message || 'Something went wrong. Try again.');
      if (err.code === 'auth' || err.code === 'not_found' || err.code === 'not_configured') {
        if (!isPlay) openSettings(err.message);
      }
    } finally {
      inFlight = null;
      setBusy(false);
    }
  }

  $('compose').addEventListener('submit', (e) => {
    e.preventDefault();
    generate();
  });
  $('regenerate').addEventListener('click', generate);

  // ---------------------------------------------------------------- result

  function showResult(result) {
    lastResult = result;
    const isEmail = result.format === 'email';
    $('subject-field').hidden = !isEmail;
    $('result-subject').value = isEmail ? result.subject : '';
    $('result-text').value = isEmail ? result.body : result.text;
    $('truncated-note').hidden = !result.truncated;
    $('char-meter').hidden = result.format !== 'connect';
    $('mailto').hidden = !isEmail;
    $('share').hidden = typeof navigator.share !== 'function';
    updateResultMeta();

    const section = $('result');
    section.hidden = false;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    $('result-title').focus({ preventScroll: true });
  }

  function updateResultMeta() {
    if (!lastResult) return;
    const text = $('result-text').value;
    const words = text.split(/\s+/).filter(Boolean).length;
    const labels = { linkedin: 'LinkedIn message', connect: 'Connection note', email: 'Email' };
    $('result-meta').textContent = `${labels[lastResult.format]} · ${words} words`;

    if (lastResult.format === 'connect') {
      const n = text.length;
      const fill = $('meter-fill');
      fill.style.width = Math.min(100, (n / charLimit) * 100) + '%';
      fill.dataset.level = n > charLimit ? 'over' : n > charLimit - 30 ? 'near' : 'ok';
      $('meter-label').textContent = n > charLimit ? `${n} / ${charLimit} — too long for LinkedIn` : `${n} / ${charLimit}`;
    }
    if (lastResult.format === 'email') {
      const subject = $('result-subject').value;
      $('mailto').href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    }
  }
  $('result-text').addEventListener('input', updateResultMeta);
  $('result-subject').addEventListener('input', updateResultMeta);

  $('copy').addEventListener('click', async () => {
    const text = $('result-text').value;
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch (_) {
      const ta = $('result-text');
      ta.focus();
      ta.select();
      toast('Selected. Press copy on your keyboard.');
    }
  });

  $('share').addEventListener('click', async () => {
    try {
      await navigator.share({ title: $('result-subject').value || undefined, text: $('result-text').value });
    } catch (err) {
      if (err && err.name !== 'AbortError') toast('Sharing is not available here.');
    }
  });

  // ----------------------------------------------------------------- quota

  let lastQuota = null;
  const ads = window.NFW.ads;
  const adUnitId = config.admob && config.admob.rewardedAdUnit;
  const canShowAds = () => isPlay && !!ads && !!adUnitId && ads.available();

  function renderQuota(q) {
    if (!q || typeof q.limit !== 'number') return;
    lastQuota = q;
    const left = typeof q.remaining === 'number' ? q.remaining : Math.max(0, q.limit - (q.used || 0));
    const el = $('quota');
    el.textContent = `${left} left`;
    el.dataset.level = left === 0 ? 'empty' : left <= 5 ? 'low' : 'ok';
    const reset = q.resetsAt ? new Date(q.resetsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : '';
    el.title = `${q.free || 25} free each month, plus ${q.rewardSize || 25} for each ad you watch.` + (reset ? ` Resets ${reset}.` : '');
    el.hidden = false;
    renderRewardBox(left);
  }

  /** Offer a rewarded ad when the user is running low, never before. */
  function renderRewardBox(left) {
    const box = $('reward-box');
    const q = lastQuota;
    const show = !!q && canShowAds() && q.canEarnReward && left <= 5;
    box.hidden = !show;
    if (!show) return;
    const size = q.rewardSize || 25;
    $('reward-text').textContent = left === 0
      ? `You’re out of messages for this month. Watch a short ad to get ${size} more.`
      : `${left} message${left === 1 ? '' : 's'} left this month.`;
    $('watch-ad').textContent = `Watch an ad for ${size} more`;
  }

  /** Poll the proxy until the verified reward shows up (AdMob calls it within seconds). */
  async function waitForReward(before) {
    const provider = PV.create(config, null, { installId });
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, i === 0 ? 800 : 1500));
      try {
        const q = await provider.quota();
        if (q && q.rewards > before) return q;
      } catch (_) { /* keep trying */ }
    }
    return null;
  }

  $('watch-ad').addEventListener('click', async () => {
    const btn = $('watch-ad');
    if (btn.disabled || !lastQuota) return;
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'Loading ad…';
    const before = lastQuota.rewards || 0;
    try {
      const { rewarded } = await ads.showRewarded({ adUnitId, userId: installId });
      if (!rewarded) {
        toast('Finish the ad to get the extra messages.');
        return;
      }
      btn.textContent = 'Adding messages…';
      const q = await waitForReward(before);
      if (q) {
        renderQuota(q);
        hideFormError();
        toast(`${q.rewardSize || 25} messages added.`);
      } else {
        toast('Your messages are on the way. They’ll show up shortly.');
      }
    } catch (err) {
      toast(err.message || 'No ad is available right now.');
    } finally {
      btn.disabled = false;
      if (btn.textContent !== label && $('reward-box').hidden === false) btn.textContent = label;
      if (lastQuota) renderRewardBox(lastQuota.remaining);
    }
  });

  // -------------------------------------------------------------- settings

  const dialog = $('settings');
  const sType = $('s-type');
  const sBase = $('s-base');
  const sModel = $('s-model');
  const sKey = $('s-key');
  const sStatus = $('s-status');

  Object.entries(PV.PRESETS).forEach(([value, preset]) => {
    sType.append(new Option(preset.label, value));
  });

  function setStatus(msg, kind) {
    sStatus.textContent = msg || '';
    sStatus.dataset.kind = kind || '';
  }

  function applyPresetHints() {
    const preset = PV.PRESETS[sType.value];
    $('s-key-hint').textContent = preset.keyRequired ? 'stored only on this device' : 'optional for local servers';
  }

  function openSettings(message) {
    sType.value = PV.PRESETS[state.provider.type] ? state.provider.type : 'anthropic';
    sBase.value = state.provider.baseUrl;
    sModel.value = state.provider.model;
    sKey.value = S.secret.get();
    applyPresetHints();
    setStatus(message || '', message ? 'error' : '');
    if (!dialog.open) dialog.showModal();
  }

  sType.addEventListener('change', () => {
    const presets = Object.values(PV.PRESETS);
    const preset = PV.PRESETS[sType.value];
    if (!sBase.value || presets.some((p) => p.baseUrl === sBase.value)) sBase.value = preset.baseUrl;
    if (!sModel.value || presets.some((p) => p.model && p.model === sModel.value)) sModel.value = preset.model;
    applyPresetHints();
    setStatus('');
  });

  function readSettingsForm() {
    return { type: sType.value, baseUrl: sBase.value.trim(), model: sModel.value.trim(), apiKey: sKey.value.trim() };
  }

  /** Returns an error message, or '' when the settings are usable. */
  function checkSettings(s) {
    if (!PV.PRESETS[s.type]) return 'Choose a provider.';
    let url;
    try { url = new URL(s.baseUrl); } catch (_) { return 'Enter a full server URL, starting with https://'; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'The server URL must start with https:// or http://';
    if (!s.model) return 'Enter the model name.';
    if (PV.PRESETS[s.type].keyRequired && !s.apiKey) return 'Enter your API key.';
    return '';
  }

  function insecureWarning(s) {
    try {
      const u = new URL(s.baseUrl);
      const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname);
      return u.protocol === 'http:' && !local ? ' Warning: this server is not encrypted (http).' : '';
    } catch (_) { return ''; }
  }

  $('s-save').addEventListener('click', () => {
    const s = readSettingsForm();
    const problem = checkSettings(s);
    if (problem) return setStatus(problem, 'error');
    state.provider = { type: s.type, baseUrl: s.baseUrl, model: s.model };
    S.secret.set(s.apiKey);
    flushSave();
    dialog.close();
    hideFormError();
    toast('Provider saved.' + insecureWarning(s));
  });

  let testCtrl = null;
  $('s-test').addEventListener('click', async () => {
    const s = readSettingsForm();
    const problem = checkSettings(s);
    if (problem) return setStatus(problem, 'error');
    if (testCtrl) testCtrl.abort();
    testCtrl = new AbortController();
    setStatus('Testing…', '');
    try {
      await PV.create(config, s, {}).test({ signal: testCtrl.signal });
      setStatus('Connected. Remember to Save.' + insecureWarning(s), 'ok');
    } catch (err) {
      if (err.code !== 'aborted') setStatus(err.message, 'error');
    } finally {
      testCtrl = null;
    }
  });

  dialog.addEventListener('close', () => { if (testCtrl) testCtrl.abort(); });
  dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  // Settings file: { "nfwSettings": 1, "provider", "baseUrl", "model", "apiKey"? }
  $('s-import').addEventListener('click', () => $('s-file').click());
  $('s-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 10000) return setStatus('That file is too large to be a settings file.', 'error');
    let data;
    try { data = JSON.parse(await file.text()); } catch (_) { return setStatus('That file is not valid JSON.', 'error'); }
    if (!data || data.nfwSettings !== 1) return setStatus('Not an After Hello settings file (missing "nfwSettings": 1).', 'error');
    const s = {
      type: String(data.provider || ''),
      baseUrl: String(data.baseUrl || ''),
      model: String(data.model || ''),
      apiKey: typeof data.apiKey === 'string' ? data.apiKey : sKey.value,
    };
    if (!PV.PRESETS[s.type]) return setStatus('Unknown provider "' + s.type.slice(0, 40) + '".', 'error');
    sType.value = s.type;
    sBase.value = s.baseUrl;
    sModel.value = s.model;
    sKey.value = s.apiKey;
    applyPresetHints();
    const problem = checkSettings(readSettingsForm());
    setStatus(problem ? 'Imported, but: ' + problem : 'Imported. Review, then Save.', problem ? 'error' : 'ok');
  });

  $('s-export').addEventListener('click', () => {
    const s = readSettingsForm();
    const json = JSON.stringify({ nfwSettings: 1, provider: s.type, baseUrl: s.baseUrl, model: s.model }, null, 2);
    const url = URL.createObjectURL(new Blob([json + '\n'], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'followup-writer-settings.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus('Exported (without your API key).', 'ok');
  });

  // ------------------------------------------------------------------ init

  function init() {
    renderPoints('sender-points');
    renderPoints('topics');
    updateProfileSummary();

    const profileEmpty = !state.profile.name.trim() && !state.profile.points.some((p) => p.trim());
    $('profile-card').open = profileEmpty;

    $('version').textContent = `v${config.appVersion}${isPlay ? '' : ' · open source'}`;
    $('privacy-link').href = config.privacyUrl;
    $('open-settings').hidden = isPlay;
    $('open-settings').addEventListener('click', () => openSettings());

    if (isPlay && config.showAds) {
      document.body.classList.add('has-ad');
      $('ad-slot').hidden = false; // reserves space; the native AdMob banner draws over it
      if (ads && ads.available() && config.admob && config.admob.bannerAdUnit) {
        ads.showBanner({
          adUnitId: config.admob.bannerAdUnit,
          onSize: (h) => {
            const px = Number(h) > 0 ? Math.round(Number(h)) : 0;
            document.body.style.setProperty('--ad-height', `${px}px`);
            $('ad-slot').hidden = px === 0;
          },
        });
      }
    }

    if (isPlay) {
      PV.create(config, null, { installId }).quota()
        .then(renderQuota)
        .catch(() => { /* quota shows after the first message instead */ });
    } else if (!PV.isConfigured(providerSettings())) {
      showFormError('Before your first message, tap the gear icon to connect your AI provider.');
    }
  }

  init();
})();
