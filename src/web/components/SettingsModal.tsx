import { useState } from 'react';
import type { ClientAiConfig, PublicServerConfig } from '../../shared/types.js';
import { HOSTED_DIRECT_BUILD, OFFLINE_BUILD, resolveHostedAiEndpoint } from '../api/ai-client.js';

interface SettingsModalProps {
  nickname: string;
  accessCode: string;
  clientAiConfig: ClientAiConfig | null;
  rememberHostedKey: boolean;
  serverConfig: PublicServerConfig;
  mediaCount: number;
  onSaveNickname: (name: string) => void;
  onSaveAccessCode: (code: string) => void;
  onSaveClientAi: (cfg: ClientAiConfig | null, rememberKey?: boolean) => boolean | void;
  onCleanupUnusedMedia: () => Promise<number>;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function SettingsModal({
  nickname,
  accessCode,
  clientAiConfig,
  rememberHostedKey,
  serverConfig,
  mediaCount,
  onSaveNickname,
  onSaveAccessCode,
  onSaveClientAi,
  onCleanupUnusedMedia,
  onClose,
  onNotify,
}: SettingsModalProps) {
  const [nameDraft, setNameDraft] = useState(nickname);
  const [codeDraft, setCodeDraft] = useState(accessCode);
  const [endpoint, setEndpoint] = useState(clientAiConfig?.endpoint ?? '');
  const [model, setModel] = useState(clientAiConfig?.model ?? '');
  const [apiKey, setApiKey] = useState(clientAiConfig?.apiKey ?? '');
  const [rememberKey, setRememberKey] = useState(rememberHostedKey);
  const [aiError, setAiError] = useState('');
  const [cleaning, setCleaning] = useState(false);

  const allowByok = serverConfig.allowClientAiConfig || OFFLINE_BUILD || HOSTED_DIRECT_BUILD;

  function saveAll() {
    if (HOSTED_DIRECT_BUILD && (endpoint.trim() || model.trim() || apiKey.trim())) {
      try {
        if (!endpoint.trim() || !model.trim()) throw new Error('请同时填写 AI 服务接口及模型。');
        resolveHostedAiEndpoint(endpoint);
        if (apiKey.trim() && !/^[\x21-\x7e]{1,4096}$/.test(apiKey.trim())) {
          throw new Error('API Key 格式无效，请检查是否夹有空格或换行。');
        }
      } catch (error) {
        setAiError(error instanceof Error ? error.message : 'AI 配置无效。');
        return;
      }
    }
    onSaveNickname(nameDraft.trim());
    onSaveAccessCode(codeDraft.trim());
    const cfg = endpoint.trim() && model.trim() ? {
      endpoint:endpoint.trim(), model:model.trim(), apiKey:apiKey.trim(),
    } : null;
    const saved = allowByok ? onSaveClientAi(cfg, HOSTED_DIRECT_BUILD && rememberKey) : undefined;
    onNotify(saved === false
      ? '浏览器未保存 AI 设置；本次页面仍可使用。'
      : HOSTED_DIRECT_BUILD && cfg?.apiKey
        ? rememberKey ? 'Key 已保存在此浏览器。' : '接口和模型已保存；Key 仅在当前页面有效。'
        : '设置已保存在本地浏览器。');
    onClose();
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="工作台设置" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>工作台设置（仅存本地浏览器）</h2>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="modal-body">
          <label className="field">
            <span className="field-label">出题人昵称（自动写入 author / updated_by / exporter）</span>
            <input
              className="input"
              placeholder="例如：Alice"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
            />
          </label>

          {serverConfig.requiresAccessCode && (
            <label className="field">
              <span className="field-label">站点共享访问口令（用于保护 AI 额度）</span>
              <input
                className="input"
                type="password"
                placeholder="向管理员获取访问口令"
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
              />
            </label>
          )}

          <div className="field" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="field-head">
              <span className="field-label">自定义 OpenAI-Compatible AI 配置（BYOK）</span>
              <span className={`badge ${allowByok ? 'ready' : ''}`}>
                {HOSTED_DIRECT_BUILD ? '浏览器直连' : OFFLINE_BUILD ? '离线直连' : allowByok ? '服务端已允许' : '管理员未开启'}
              </span>
            </div>
            <div className="field-hint">
              {HOSTED_DIRECT_BUILD ? (
                <>
                  每位出题人使用自己的 API Key，本站不提供共享密钥。仅在主动使用 AI 时，浏览器将请求内容和 API Key 直接发送给下方服务，不经过本站。
                  接口和模型记在本机。你可以选择记住 Key；不勾选时，Key 只在当前页面有效。
                </>
              ) : (<>
              {serverConfig.aiEnabled
                ? `服务端已默认启用托管 AI（模型提示：${serverConfig.defaultModelHint ?? '已配置'}），留空下方配置即可直接使用。`
                : '服务端未默认配置全局 AI 密钥。'}
              {allowByok
                ? ' 密钥仅保存在当前浏览器 localStorage 中，绝不落盘到服务端日志。'
                : ' 如需允许同学自带 API Key，请联系运维将环境变量 ALLOW_CLIENT_AI_CONFIG 设为 true。'}
              </>)}
            </div>

            {allowByok && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 }}>
                <input
                  className="input"
                  aria-label="AI 服务接口"
                  placeholder={HOSTED_DIRECT_BUILD ? 'HTTPS Base URL 或完整接口' : 'Base URL 或完整接口（如 https://api.deepseek.com/v1）'}
                  spellCheck={false}
                  autoCapitalize="none"
                  value={endpoint}
                  onChange={(e) => {
                    if (HOSTED_DIRECT_BUILD && e.target.value !== endpoint) setApiKey('');
                    setEndpoint(e.target.value);
                    setAiError('');
                  }}
                />
                <input
                  className="input"
                  aria-label="AI 模型名称"
                  placeholder="模型名称（如 deepseek-chat / gpt-4o-mini / qwen-plus）"
                  value={model}
                  onChange={(e) => { setModel(e.target.value); setAiError(''); }}
                />
                <input
                  className="input"
                  type="password"
                  aria-label="AI API Key"
                  autoComplete={HOSTED_DIRECT_BUILD ? 'off' : undefined}
                  placeholder={HOSTED_DIRECT_BUILD ? '自己的 API Key' : 'API Key（可选，如无鉴权接口可留空）'}
                  value={apiKey}
                  onChange={(e) => { setApiKey(e.target.value); setAiError(''); }}
                />
                {HOSTED_DIRECT_BUILD && (
                  <label style={{ display:'flex', alignItems:'center', gap:8, minHeight:36 }}>
                    <input type="checkbox" checked={rememberKey} onChange={e => setRememberKey(e.target.checked)} />
                    <span>在此浏览器记住 Key</span>
                  </label>
                )}
                <div className="field-hint">
                  {HOSTED_DIRECT_BUILD
                    ? '只在自己的设备上记住 Key；取消勾选并保存即可清除。请使用支持浏览器跨域请求的可信 HTTPS 接口，不要发送保密赛题。'
                    : '注意：服务端代理模式强制拦截内网/回环/云元数据地址，且默认仅允许 https://。'}
                </div>
                {aiError && <div role="alert" className="field-hint">{aiError}</div>}
              </div>
            )}
          </div>

          <div className="field" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="field-head">
              <span className="field-label">本地 IndexedDB 媒体缓存（当前 {mediaCount} 个文件）</span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={cleaning}
                onClick={async () => {
                  setCleaning(true);
                  try {
                    const removed = await onCleanupUnusedMedia();
                    onNotify(removed > 0 ? `已清理 ${removed} 个未被任何题目引用的缓存媒体。` : '没有未引用的多余媒体。');
                  } finally {
                    setCleaning(false);
                  }
                }}
              >
                清理未引用媒体
              </button>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={saveAll}>
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
}
