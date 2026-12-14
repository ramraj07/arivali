'use strict';

// Browser-side streaming clients for Claude (Messages API) and GPT (Responses API),
// with each provider's server-side web search tool, so answers come with real links.
const ArivaliLLM = (() => {
  const MODELS = {
    anthropic: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
    ],
    openai: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
      { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
    ],
  };
  const PROVIDER_LABEL = { anthropic: 'Anthropic', openai: 'OpenAI' };

  // Models that accept the server-side refusal fallback ("default" form).
  const FALLBACK_MODELS = /^claude-(opus-5-5|opus-5|sonnet-5-5|fable-5-1|fable-5-2)$/;

  async function* readSSE(response) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let idx;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = 'message';
        const data = [];
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        }
        if (!data.length) continue;
        const raw = data.join('\n');
        if (raw === '[DONE]') return;
        try {
          yield { event, data: JSON.parse(raw) };
        } catch {
          /* skip non-JSON keepalives */
        }
      }
    }
  }

  async function httpError(res) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      msg += ': ' + (j.error?.message || j.detail?.message || JSON.stringify(j));
    } catch { /* ignore */ }
    const err = new Error(msg);
    err.status = res.status;
    return err;
  }

  // Normalizes to { input (all prompt tokens), cached, output }. Anthropic's input_tokens
  // excludes cache reads and writes, so add them back for the total.
  function setAnthropicUsage(usage, u) {
    if (!u) return;
    if (u.input_tokens != null) {
      const read = u.cache_read_input_tokens || 0;
      usage.input = u.input_tokens + read + (u.cache_creation_input_tokens || 0);
      usage.cached = read;
    }
    if (u.output_tokens != null) usage.output = u.output_tokens;
  }

  // Accept either a single prompt or a whole conversation.
  function toMessages(opts) {
    return opts.messages ? opts.messages.map((m) => ({ ...m })) : [{ role: 'user', content: opts.prompt }];
  }

  function addSource(list, url, title) {
    if (!url || !/^https?:/i.test(url) || list.some((s) => s.url === url)) return;
    list.push({ url, title: title || '' });
  }

  // ---------- Claude ----------
  // Conversations only grow at the end, so automatic caching (top-level cache_control)
  // re-reads everything up to the previous turn from cache on the next request.

  async function askClaude(opts) {
    const { model, effort, system, key, signal, maxSearches = 3, onText, onStatus } = opts;
    const headers = {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    const base = {
      model,
      max_tokens: 16000,
      stream: true,
      system,
      output_config: { effort },
      cache_control: { type: 'ephemeral' },
    };
    if (maxSearches > 0) base.tools = [{ type: 'web_search_20260318', name: 'web_search', max_uses: maxSearches }];
    // Thinking is left at its default (adaptive) on every listed model.
    if (FALLBACK_MODELS.test(model)) {
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      base.fallbacks = 'default';
    }

    const messages = toMessages(opts);
    const out = { text: '', citations: [], sources: [], model, stopReason: null, usage: {} };

    // A long search turn can pause (stop_reason "pause_turn"); send it back to continue.
    for (let round = 0; round < 4; round++) {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', headers, body: JSON.stringify({ ...base, messages }), signal,
      });
      if (!res.ok) throw await httpError(res);

      const blocks = [];
      for await (const { data } of readSSE(res)) {
        switch (data.type) {
          case 'message_start':
            if (data.message?.model) out.model = data.message.model;
            if (round === 0) setAnthropicUsage(out.usage, data.message?.usage);
            break;
          case 'content_block_start': {
            const b = structuredClone(data.content_block);
            blocks[data.index] = b;
            if (b.type === 'text') {
              b.text = b.text || '';
              if (b.text) { out.text += b.text; onText?.(out.text); }
            } else if (b.type === 'server_tool_use') {
              b._json = '';
              if (b.name === 'web_search') onStatus?.('Searching the web…');
            } else if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
              for (const r of b.content) addSource(out.sources, r.url, r.title);
              onStatus?.('Reading results…');
            }
            break;
          }
          case 'content_block_delta': {
            const b = blocks[data.index];
            const d = data.delta;
            if (!b) break;
            if (d.type === 'text_delta') {
              b.text += d.text;
              out.text += d.text;
              onText?.(out.text);
            } else if (d.type === 'citations_delta') {
              (b.citations ||= []).push(d.citation);
              addSource(out.citations, d.citation?.url, d.citation?.title);
            } else if (d.type === 'input_json_delta') {
              b._json = (b._json || '') + d.partial_json;
            } else if (d.type === 'thinking_delta') {
              b.thinking = (b.thinking || '') + d.thinking;
            } else if (d.type === 'signature_delta') {
              b.signature = (b.signature || '') + d.signature;
            }
            break;
          }
          case 'content_block_stop': {
            const b = blocks[data.index];
            if (b && '_json' in b) {
              try { b.input = b._json ? JSON.parse(b._json) : (b.input || {}); } catch { b.input = b.input || {}; }
              delete b._json;
              if (b.name === 'web_search' && b.input?.query) onStatus?.(`Searching: ${b.input.query}`);
            }
            break;
          }
          case 'message_delta':
            if (data.delta?.stop_reason) out.stopReason = data.delta.stop_reason;
            if (round === 0) setAnthropicUsage(out.usage, data.usage);
            break;
          case 'error':
            throw new Error(data.error?.message || 'Stream error');
        }
      }

      if (out.stopReason !== 'pause_turn') break;
      const content = blocks.filter((b) => b && !(b.type === 'text' && !b.text));
      messages.push({ role: 'assistant', content });
    }
    if (out.stopReason === 'refusal') out.text ||= '_The model declined to comment on this part._';
    return out;
  }

  // ---------- GPT (Responses API) ----------

  async function askOpenAI(opts) {
    const { model, effort, system, key, signal, maxSearches = 3, cacheKey, onText, onStatus } = opts;
    // OpenAI caches matching prefixes automatically; a stable prompt_cache_key per
    // conversation keeps its requests on the same cache.
    const body = {
      model,
      stream: true,
      store: false,
      instructions: system,
      input: toMessages(opts),
      max_output_tokens: 16000,
    };
    if (cacheKey) body.prompt_cache_key = cacheKey;
    if (maxSearches > 0) {
      body.tools = [{ type: 'web_search' }];
      body.max_tool_calls = maxSearches;
      body.include = ['web_search_call.action.sources'];
    }
    if (effort) body.reasoning = { effort: effort === 'max' || effort === 'xhigh' ? 'high' : effort };

    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw await httpError(res);

    const out = { text: '', citations: [], sources: [], model, stopReason: null, usage: {} };
    for await (const { data } of readSSE(res)) {
      switch (data.type) {
        case 'response.created':
          if (data.response?.model) out.model = data.response.model;
          break;
        case 'response.web_search_call.searching':
          onStatus?.('Searching the web…');
          break;
        case 'response.output_item.done': {
          const item = data.item || {};
          if (item.type === 'web_search_call') {
            const q = item.action?.query || item.action?.queries?.[0];
            if (q) onStatus?.(`Searching: ${q}`);
            for (const s of item.action?.sources || []) addSource(out.sources, s.url, s.title);
          }
          break;
        }
        case 'response.output_text.delta':
          out.text += data.delta;
          onText?.(out.text);
          break;
        case 'response.output_text.annotation.added':
          if (data.annotation?.type === 'url_citation') addSource(out.citations, data.annotation.url, data.annotation.title);
          break;
        case 'response.completed':
        case 'response.incomplete': {
          const r = data.response || {};
          out.stopReason = r.status;
          out.usage = {
            input: r.usage?.input_tokens,
            cached: r.usage?.input_tokens_details?.cached_tokens || 0,
            output: r.usage?.output_tokens,
          };
          for (const item of r.output || []) {
            if (item.type !== 'message') continue;
            for (const c of item.content || []) {
              for (const a of c.annotations || []) {
                if (a.type === 'url_citation') addSource(out.citations, a.url, a.title);
              }
            }
          }
          break;
        }
        case 'response.failed':
          throw new Error(data.response?.error?.message || 'Response failed');
        case 'error':
          throw new Error(data.message || data.error?.message || 'Stream error');
      }
    }
    return out;
  }

  function askWithSearch(opts) {
    return opts.provider === 'openai' ? askOpenAI(opts) : askClaude(opts);
  }

  return { MODELS, PROVIDER_LABEL, readSSE, httpError, askWithSearch };
})();
