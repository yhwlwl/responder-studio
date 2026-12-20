import type { ClientAiConfig } from '../../shared/types.js';
import { resolveHostedAiEndpoint } from './ai-client.js';

const prefsKey = 'responder_studio_hosted_ai_preferences';
const storedKey = 'responder_studio_hosted_ai_key.v1';
type LocalStore = Pick<Storage,'getItem'|'setItem'|'removeItem'>;
const KEY = /^[\x21-\x7e]{1,4096}$/;

export function loadHostedAiPreference(storage?: LocalStore): { config: ClientAiConfig | null; rememberKey: boolean } {
  try {
    const store = storage ?? window.localStorage;
    const raw = store.getItem(prefsKey);
    if (!raw || raw.length > 8192) return {config:null,rememberKey:false};
    const prefs = JSON.parse(raw) as Partial<ClientAiConfig> | null;
    if (!prefs || typeof prefs.endpoint !== 'string' || typeof prefs.model !== 'string' || !prefs.model.trim()) {
      return {config:null,rememberKey:false};
    }
    const endpoint = resolveHostedAiEndpoint(prefs.endpoint).href;
    let apiKey = '';
    try {
      const saved = store.getItem(storedKey);
      if (saved && saved.length <= 12_000) {
        const item = JSON.parse(saved) as { endpoint?: unknown; apiKey?: unknown } | null;
        if (item?.endpoint === endpoint && typeof item.apiKey === 'string' && KEY.test(item.apiKey)) apiKey = item.apiKey;
      }
    } catch { /* Keep valid non-secret preferences even if Key lookup is broken. */ }
    return {config:{endpoint:prefs.endpoint,model:prefs.model,apiKey},rememberKey:Boolean(apiKey)};
  } catch {
    return {config:null,rememberKey:false};
  }
}

export function saveHostedAiPreference(cfg: ClientAiConfig | null, rememberKey: boolean, storage?: LocalStore): boolean {
  try {
    const store = storage ?? window.localStorage;
    // Delete the previous secret before changing endpoints or honoring an opt-out.
    store.removeItem(storedKey);
    if (!cfg) { store.removeItem(prefsKey); return true; }
    const endpoint = resolveHostedAiEndpoint(cfg.endpoint).href;
    if (!cfg.model.trim()) return false;
    store.setItem(prefsKey, JSON.stringify({ endpoint:cfg.endpoint, model:cfg.model }));
    if (rememberKey && cfg.apiKey) {
      if (!KEY.test(cfg.apiKey)) return false;
      store.setItem(storedKey, JSON.stringify({endpoint,apiKey:cfg.apiKey}));
    }
    return true;
  } catch {
    return false;
  }
}
