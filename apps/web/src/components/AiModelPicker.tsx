import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_PROVIDER_PRESETS,
  type AiModelOption,
  type AiProviderPreset
} from '@readbook/shared';
import { Check, ChevronDown, Server } from 'lucide-react';

interface AiModelPickerProps {
  id: string;
  tier: 'fast' | 'strong';
  value: string;
  onChange: (value: string) => void;
  baseUrl: string;
  remoteModels: string[];
  placeholder?: string;
}

function detectPresetForBaseUrl(baseUrl: string): AiProviderPreset | null {
  const lower = baseUrl.trim().toLowerCase();
  if (!lower) return null;
  if (lower.includes('openai.com')) {
    return AI_PROVIDER_PRESETS.find((p) => p.id === 'openai') ?? null;
  }
  if (lower.includes('deepseek.com')) {
    return AI_PROVIDER_PRESETS.find((p) => p.id === 'deepseek') ?? null;
  }
  if (lower.includes('generativelanguage.googleapis.com')) {
    return AI_PROVIDER_PRESETS.find((p) => p.id === 'gemini') ?? null;
  }
  if (lower.includes('11434') || lower.includes('ollama')) {
    return AI_PROVIDER_PRESETS.find((p) => p.id === 'ollama') ?? null;
  }
  return AI_PROVIDER_PRESETS.find((p) => p.baseUrl.toLowerCase() === lower) ?? null;
}

function sortByTier(models: AiModelOption[], tier: 'fast' | 'strong'): AiModelOption[] {
  return [...models].sort((a, b) => {
    const aPreferred = a.tier === tier || a.tier === 'both' ? 0 : 1;
    const bPreferred = b.tier === tier || b.tier === 'both' ? 0 : 1;
    return aPreferred - bPreferred;
  });
}

export function AiModelPicker({
  id,
  tier,
  value,
  onChange,
  baseUrl,
  remoteModels,
  placeholder
}: AiModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setFilterText('');
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setFilterText('');
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const matchedPreset = useMemo(() => detectPresetForBaseUrl(baseUrl), [baseUrl]);

  const presetGroups = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const providers = matchedPreset
      ? [matchedPreset, ...AI_PROVIDER_PRESETS.filter((p) => p.id !== matchedPreset.id)]
      : AI_PROVIDER_PRESETS;

    return providers
      .map((provider) => {
        const sorted = sortByTier(provider.models, tier);
        const filtered = q
          ? sorted.filter(
              (m) =>
                m.id.toLowerCase().includes(q) ||
                m.label.toLowerCase().includes(q) ||
                m.note.toLowerCase().includes(q)
            )
          : sorted;
        return {
          providerId: provider.id,
          providerLabel: provider.label,
          isMatched: matchedPreset?.id === provider.id,
          models: filtered
        };
      })
      .filter((g) => g.models.length > 0);
  }, [matchedPreset, filterText, tier]);

  const filteredRemoteModels = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return remoteModels;
    return remoteModels.filter((m) => m.toLowerCase().includes(q));
  }, [remoteModels, filterText]);

  const handleSelect = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
    setFilterText('');
  };

  return (
    <div ref={rootRef} className="relative">
      <div className="relative flex items-center">
        <input
          id={id}
          type="text"
          required
          autoComplete="off"
          value={value}
          onFocus={() => {
            setOpen(true);
            setFilterText('');
          }}
          onChange={(e) => {
            const next = e.target.value;
            onChange(next);
            setFilterText(next);
            if (!open) setOpen(true);
          }}
          placeholder={placeholder}
          className="input-editorial pr-9 font-mono text-[13px]"
        />
        <button
          type="button"
          aria-label="展开模型列表"
          onClick={() => {
            setOpen((prev) => {
              if (!prev) setFilterText('');
              return !prev;
            });
          }}
          className="absolute right-2 p-1 rounded-md text-muted hover:text-primary transition-colors cursor-pointer"
        >
          <ChevronDown
            className={`w-4 h-4 transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
          />
        </button>
      </div>

      {open && (
        <div
          className="absolute left-0 right-0 z-30 mt-1.5 rounded-xl border shadow-lg overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)'
          }}
        >
          <div className="max-h-72 overflow-y-auto py-1.5 divide-y divide-[var(--border-subtle)]">
            {filteredRemoteModels.length > 0 && (
              <div className="py-1">
                <div className="px-3 py-1 text-[11px] font-semibold text-muted flex items-center gap-1.5">
                  <Server className="w-3 h-3" />
                  <span>接口实时模型 ({filteredRemoteModels.length})</span>
                </div>
                {filteredRemoteModels.map((modelId) => {
                  const selected = value.trim() === modelId;
                  return (
                    <button
                      key={`remote-${modelId}`}
                      type="button"
                      onClick={() => handleSelect(modelId)}
                      className="w-full text-left px-3 py-1.5 flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer hover:bg-[var(--bg-canvas)]"
                      style={selected ? { backgroundColor: 'var(--accent-soft)' } : undefined}
                    >
                      <span className="font-mono truncate">{modelId}</span>
                      {selected && (
                        <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {presetGroups.map((group) => (
              <div key={group.providerId} className="py-1">
                <div className="px-3 py-1 text-[11px] font-semibold text-muted flex items-center justify-between">
                  <span>{group.providerLabel}</span>
                  {group.isMatched && (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded-md font-medium"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent-primary)'
                      }}
                    >
                      当前接口
                    </span>
                  )}
                </div>
                {group.models.map((item) => {
                  const selected = value.trim() === item.id;
                  return (
                    <button
                      key={`${group.providerId}-${item.id}`}
                      type="button"
                      onClick={() => handleSelect(item.id)}
                      className="w-full text-left px-3 py-2 transition-colors cursor-pointer hover:bg-[var(--bg-canvas)]"
                      style={selected ? { backgroundColor: 'var(--accent-soft)' } : undefined}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-xs font-semibold truncate">{item.id}</span>
                          {item.badge && (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded-md font-medium shrink-0"
                              style={{
                                backgroundColor: 'var(--accent-soft)',
                                color: 'var(--accent-primary)'
                              }}
                            >
                              {item.badge}
                            </span>
                          )}
                        </div>
                        {selected && (
                          <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                        )}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5 truncate">{item.note}</div>
                    </button>
                  );
                })}
              </div>
            ))}

            {filteredRemoteModels.length === 0 && presetGroups.length === 0 && (
              <div className="px-3 py-3 text-xs text-muted">
                未匹配预设模型，可直接按当前输入的自定义模型 ID「
                <span className="font-mono text-primary">{value.trim()}</span>」保存。
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
