/*
 * After Hello — AI providers.
 *
 * Every provider exposes the same interface:
 *   generate(input, { signal }) -> Promise<{ text, subject, body, format, truncated, quota? }>
 *   test({ signal })            -> Promise<void>   (direct providers only)
 *   quota({ signal })           -> Promise<quota>  (proxy only)
 *
 * Play flavor: `proxy` only. The app sends structured fields, never a prompt,
 * so the proxy cannot be used as a free general-purpose model endpoint.
 * FOSS flavor: `anthropic`, `openai`, `openai-compatible`, all user-configured.
 */
(function (root) {
  'use strict';
  const NFW = (root.NFW = root.NFW || {});
  const P = NFW.prompt;

  const TIMEOUT_MS = 45000;
  const RETRYABLE = new Set([429, 500, 502, 503, 504, 529]);

  const PRESETS = Object.freeze({
    anthropic: Object.freeze({ label: 'Anthropic (Claude)', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-5-5', keyRequired: true }),
    openai: Object.freeze({ label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '', keyRequired: true }),
    'openai-compatible': Object.freeze({ label: 'OpenAI-compatible (Ollama, LM Studio, OpenRouter...)', baseUrl: 'http://localhost:11434/v1', model: '', keyRequired: false }),
  });

  class ProviderError extends Error {
    constructor(code, message, extra) {
      super(message);
      this.name = 'ProviderError';
      this.code = code;
      Object.assign(this, extra || {});
    }
  }

  const trimSlash = (u) => String(u || '').replace(/\/+$/, '');

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new ProviderError('aborted', 'Cancelled.'));
        }, { once: true });
      }
    });
  }

  /** fetch with timeout, caller cancellation, and safe JSON parsing. */
  async function request(url, init, signal) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException('Timed out', 'TimeoutError')), TIMEOUT_MS);
    const forward = () => ctrl.abort(signal.reason);
    if (signal) {
      if (signal.aborted) ctrl.abort(signal.reason);
      else signal.addEventListener('abort', forward, { once: true });
    }
    try {
      const res = await fetch(url, Object.assign({}, init, { signal: ctrl.signal, credentials: 'omit', cache: 'no-store' }));
      const raw = await res.text();
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
      return { res, body };
    } catch (err) {
      if (err && err.name === 'TimeoutError') throw new ProviderError('timeout', 'The AI service took too long to answer. Try again.');
      if (err && err.name === 'AbortError') throw new ProviderError('aborted', 'Cancelled.');
      throw new ProviderError('network', 'Could not reach the AI service. Check your connection and the server URL.');
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', forward);
    }
  }

  async function withRetry(doRequest, signal) {
    for (let attempt = 0; ; attempt++) {
      const r = await doRequest();
      if (!RETRYABLE.has(r.res.status) || attempt >= 1) return r;
      const after = Number(r.res.headers.get('retry-after'));
      await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 8000) : 1500, signal);
    }
  }

  function errorDetail(body) {
    if (!body) return '';
    const e = body.error;
    const msg = (e && typeof e === 'object' ? e.message : e) || body.message || '';
    return String(msg).slice(0, 200);
  }

  function httpError(name, r) {
    const s = r.res.status;
    const detail = errorDetail(r.body);
    // Gateways such as LiteLLM also answer 401 when the key is fine but isn't
    // allowed that model, so pass the server's own reason along.
    if (s === 401 || s === 403) return new ProviderError('auth', `${name} rejected the request: check the API key and model name in Settings.${detail ? ' (' + detail + ')' : ''}`);
    if (s === 404) return new ProviderError('not_found', `${name} could not find that endpoint or model. Check the server URL and model name in Settings.${detail ? ' (' + detail + ')' : ''}`);
    if (s === 429) return new ProviderError('rate_limited', `${name} is limiting requests right now. Wait a moment and try again.`);
    if (s >= 500) return new ProviderError('unavailable', `${name} is temporarily unavailable. Try again shortly.`);
    return new ProviderError('http_' + s, `${name} returned an error (${s})${detail ? ': ' + detail : '.'}`);
  }

  // ---------------------------------------------------------------- direct

  function anthropic(settings) {
    const base = trimSlash(settings.baseUrl || PRESETS.anthropic.baseUrl);
    async function complete({ system, messages, maxTokens, signal }) {
      const r = await withRetry(() => request(base + '/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': settings.apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        // Thinking off, or it can use the whole token budget before writing anything.
        body: JSON.stringify({ model: settings.model, max_tokens: maxTokens || 600, thinking: { type: 'disabled' }, system, messages }),
      }, signal), signal);
      if (!r.res.ok) throw httpError('Anthropic', r);
      const blocks = (r.body && r.body.content) || [];
      return blocks.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    }
    return direct('anthropic', complete);
  }

  function openaiCompatible(settings, name) {
    const base = trimSlash(settings.baseUrl);
    async function complete({ system, messages, signal }) {
      const headers = { 'content-type': 'application/json' };
      if (settings.apiKey) headers.authorization = 'Bearer ' + settings.apiKey;
      const r = await withRetry(() => request(base + '/chat/completions', {
        method: 'POST',
        headers,
        // Token cap omitted on purpose: OpenAI and compatible servers disagree on
        // max_tokens vs max_completion_tokens. Length is bounded by the prompt.
        body: JSON.stringify({ model: settings.model, messages: [{ role: 'system', content: system }].concat(messages) }),
      }, signal), signal);
      if (!r.res.ok) throw httpError(name, r);
      const choice = r.body && r.body.choices && r.body.choices[0];
      return String((choice && choice.message && choice.message.content) || '').trim();
    }
    return direct(settings.type, complete);
  }

  function direct(id, complete) {
    return {
      id,
      generate(input, opts) {
        const o = opts || {};
        return P.generate(input, complete, { signal: o.signal, charLimit: o.charLimit });
      },
      async test(opts) {
        const text = await complete({
          system: 'Reply with the single word: ready',
          messages: [{ role: 'user', content: 'Connection test' }],
          maxTokens: 16,
          signal: opts && opts.signal,
        });
        if (!text) throw new ProviderError('empty', 'Connected, but the model returned an empty reply.');
      },
    };
  }

  // ----------------------------------------------------------------- proxy

  function proxy(config, ctx) {
    const base = trimSlash(config.proxy.baseUrl);
    const headers = () => ({
      'content-type': 'application/json',
      'x-install-id': ctx.installId,
      'x-app-version': config.appVersion,
    });

    function proxyError(r) {
      const b = r.body || {};
      if (r.res.status === 429 && b.error === 'quota_exceeded') {
        return new ProviderError('quota_exceeded', quotaMessage(b.quota), { quota: b.quota });
      }
      if (r.res.status === 400 && b.error === 'invalid_input') {
        return new ProviderError('invalid_input', b.message || 'Some fields are missing or too long.');
      }
      return httpError('The message service', r);
    }

    return {
      id: 'proxy',
      async generate(input, opts) {
        const v = P.validate(input);
        if (!v.ok) throw new ProviderError('invalid_input', v.errors[0].message, { errors: v.errors });
        const signal = opts && opts.signal;
        const r = await request(base + '/generate', { method: 'POST', headers: headers(), body: JSON.stringify(v.data) }, signal);
        if (!r.res.ok) throw proxyError(r);
        const b = r.body || {};
        if (!b.text) throw new ProviderError('empty', 'The message service returned an empty message. Try again.');
        return { text: b.text, subject: b.subject || '', body: b.body || b.text, format: v.data.format, truncated: !!b.truncated, quota: b.quota };
      },
      async quota(opts) {
        const r = await request(base + '/quota', { method: 'GET', headers: headers() }, opts && opts.signal);
        if (!r.res.ok) throw proxyError(r);
        return r.body && r.body.quota;
      },
    };
  }

  function quotaMessage(q) {
    if (!q) return 'You have used this month\u2019s messages.';
    const when = q.resetsAt ? new Date(q.resetsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : 'the start of next month';
    if (q.canEarnReward) return `You have used this month\u2019s messages. Watch a short ad to get ${q.rewardSize || 25} more, or wait until ${when}.`;
    return `You have used this month\u2019s messages, including the most you can earn from ads. More arrive on ${when}.`;
  }

  // --------------------------------------------------------------- factory

  function create(config, settings, ctx) {
    if (config.flavor === 'play') return proxy(config, ctx);
    switch (settings && settings.type) {
      case 'anthropic': return anthropic(settings);
      case 'openai': return openaiCompatible(settings, 'OpenAI');
      case 'openai-compatible': return openaiCompatible(settings, 'Your AI server');
      default: throw new ProviderError('not_configured', 'Choose an AI provider in Settings.');
    }
  }

  /** True when a FOSS provider has everything it needs to make a call. */
  function isConfigured(settings) {
    if (!settings || !PRESETS[settings.type]) return false;
    if (!settings.baseUrl || !settings.model) return false;
    return !PRESETS[settings.type].keyRequired || !!settings.apiKey;
  }

  NFW.providers = Object.freeze({ PRESETS, ProviderError, create, isConfigured, quotaMessage });
})(typeof globalThis !== 'undefined' ? globalThis : this);
