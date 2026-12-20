import { aiInput, buildAiMessages, validateAiTaskResponse } from '../../shared/ai-schema.js';
import type {
  AiGenerateRequest,
  AiGenerateResult,
  ClientAiConfig,
  PublicServerConfig,
} from '../../shared/types.js';

export const OFFLINE_BUILD =
  typeof __OFFLINE_BUILD__ !== 'undefined' && Boolean(__OFFLINE_BUILD__);

export const HOSTED_DIRECT_BUILD =
  typeof __HOSTED_DIRECT_AI__ !== 'undefined' && Boolean(__HOSTED_DIRECT_AI__);

export async function fetchPublicServerConfig(): Promise<PublicServerConfig> {
  if (HOSTED_DIRECT_BUILD) {
    return {
      siteName: 'Responder 出题工作台',
      aiEnabled: false,
      allowClientAiConfig: true,
      requiresAccessCode: false,
      siteLockUi: false,
    };
  }
  if (OFFLINE_BUILD) {
    return {
      siteName: 'Responder 出题工作台（离线单文件版）',
      aiEnabled: false,
      allowClientAiConfig: true,
      requiresAccessCode: false,
      siteLockUi: false,
    };
  }
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) throw new Error('config fetch failed');
    return (await res.json()) as PublicServerConfig;
  } catch {
    return {
      siteName: 'Responder 出题工作台',
      aiEnabled: false,
      allowClientAiConfig: false,
      requiresAccessCode: false,
      siteLockUi: false,
    };
  }
}

export async function verifySiteAccessCode(code: string): Promise<boolean> {
  if (OFFLINE_BUILD) return true;
  const res = await fetch('/api/auth/verify', {
    method: 'POST',
    headers: { 'X-Access-Code': code },
  });
  return res.ok;
}

function buildDirectEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  try {
    const u = new URL(trimmed);
    const p = u.pathname.replace(/\/+$/, '');
    u.pathname = p ? `${p}/chat/completions` : '/v1/chat/completions';
    return u.toString();
  } catch {
    return `${trimmed}/chat/completions`;
  }
}

async function readBoundedAiJson(res: Response): Promise<unknown> {
  const stream = res.body?.getReader();
  if (!stream) throw new Error('AI 接口没有返回内容。');
  const decoder = new TextDecoder();
  let size = 0, body = '';
  try {
    for (;;) {
      const {value,done} = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1_000_000) {
        await stream.cancel();
        throw new Error('AI 返回内容超过安全上限。');
      }
      body += decoder.decode(value,{stream:true});
    }
    return JSON.parse(body+decoder.decode()) as unknown;
  } finally { stream.releaseLock(); }
}

export function resolveHostedAiEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('请填写有效的 HTTPS 接口地址。');
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    url.protocol !== 'https:' || url.username || url.password ||
    url.href.includes('?') || url.href.includes('#') ||
    !host.includes('.') || /[^a-z\d.-]/.test(host) || /^\d[.\d]*$/.test(host) ||
    /\.(?:local|localhost|internal|lan|home|onion)$/.test(host)
  ) {
    throw new Error('请使用不含账号、参数或片段的公网 HTTPS 服务域名，不支持本机或内网地址。');
  }
  if (
    (typeof location !== 'undefined' && url.origin === location.origin) ||
    /(?:^|\.)stacdqz\.tech$/.test(host) || /^responder-studio(?:-[a-z\d-]+)?\.vercel\.app$/.test(host)
  ) {
    throw new Error('本站不是 AI 代理。请填写你信任的外部 AI 服务接口。');
  }
  const cleanPath = url.pathname.replace(/\/+$/, '');
  url.pathname = cleanPath.endsWith('/chat/completions')
    ? cleanPath
    : `${cleanPath || '/v1'}/chat/completions`;
  return url;
}

const HOSTED_AI_MAX_RESPONSE = 512 * 1024;

async function readHostedAiJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length') || '0');
  if (!response.body || declared > HOSTED_AI_MAX_RESPONSE) {
    await response.body?.cancel().catch(() => {});
    throw new Error('AI 响应过大或为空。');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let json = '';
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > HOSTED_AI_MAX_RESPONSE) {
        void reader.cancel().catch(() => {});
        throw new Error('AI 响应过大。');
      }
      json += decoder.decode(item.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(json + decoder.decode());
  } catch {
    throw new Error('AI 服务返回的不是有效 JSON。');
  }
}

export async function callHostedClientAi(
  request: AiGenerateRequest,
  config?: ClientAiConfig | null,
): Promise<AiGenerateResult> {
  const model = config?.model.trim();
  const key = config?.apiKey.trim();
  if (!config || !model || !key) {
    throw new Error('请在「设置」填写自己的 HTTPS AI 接口、模型和 API Key。');
  }
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error('API Key 格式无效，请检查是否夹有空格或换行。');
  }
  const endpoint = resolveHostedAiEndpoint(config.endpoint);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model,
          messages: buildAiMessages(request),
          temperature: 0.2,
        }),
      });
    } catch {
      throw new Error(controller.signal.aborted
        ? 'AI 服务请求超时。'
        : '无法直连 AI 服务。请检查接口是否可用、允许浏览器跨域请求（CORS），且不会重定向。');
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`AI 服务返回 HTTP ${response.status}，请检查接口、模型及密钥权限。`);
    }
    let data: { choices?: Array<{ message?: { content?: string } }> };
    try {
      data = (await readHostedAiJson(response)) as typeof data;
    } catch (err) {
      if (controller.signal.aborted) throw new Error('AI 服务响应超时。');
      throw err;
    }
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('AI 服务返回格式与接口不兼容。');
    try {
      return validateAiTaskResponse(request, content);
    } catch {
      throw new Error('AI 响应不符合题目格式，未写入题库。');
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function callAiGenerate(
  request: AiGenerateRequest,
  options: {
    accessCode?: string;
    clientAiConfig?: ClientAiConfig | null;
    preferClientDirect?: boolean;
  },
): Promise<AiGenerateResult> {
  if (HOSTED_DIRECT_BUILD) return callHostedClientAi(request, options.clientAiConfig);
  const payload: AiGenerateRequest = {
    task: request.task,
    params: aiInput(request),
    ...(options.clientAiConfig?.endpoint?.trim() && options.clientAiConfig.model?.trim()
      ? { clientConfig: options.clientAiConfig }
      : {}),
  };

  // 离线单文件构建无服务端代理，仅在用户主动填写自定义 AI 配置后直连浏览器 fetch
  if (OFFLINE_BUILD || options.preferClientDirect) {
    const cfg = options.clientAiConfig;
    if (!cfg || !cfg.endpoint.trim() || !cfg.model.trim()) {
      throw new Error('离线模式下请先在「设置」中填入自定义 OpenAI-Compatible AI 接口与模型。');
    }
    let url: URL;
    try { url = new URL(buildDirectEndpoint(cfg.endpoint)); }
    catch { throw new Error('AI 接口地址无效，请在设置中核对。'); }
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('AI 接口必须是无内嵌账号密码的 HTTP(S) 地址。');
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (cfg.apiKey.trim()) {
      headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
    }
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
      headers,
      body: JSON.stringify({
        model: cfg.model.trim(),
        messages: buildAiMessages(request),
        temperature: 0.2,
      }),
    });
    if (!res.ok) {
      throw new Error(`自定义 AI 接口返回状态 ${res.status}（若为跨域限制请改用 Docker 代理部署）。`);
    }
    const data = (await readBoundedAiJson(res)) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('上游 AI 响应缺少 choices[0].message.content。');
    }
    return validateAiTaskResponse(request, content);
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options.accessCode?.trim()) {
    headers['X-Access-Code'] = options.accessCode.trim();
  }

  const res = await fetch('/api/ai/generate', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // ignore
  }

  if (!res.ok) {
    const errMsg =
      (body as { error?: string } | null)?.error || `AI 请求失败（HTTP ${res.status}）`;
    throw new Error(errMsg);
  }

  return body as AiGenerateResult;
}
