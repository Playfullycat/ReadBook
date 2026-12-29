import { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  Download,
  MonitorDown,
  Share,
  Smartphone,
  Sparkles,
  X
} from 'lucide-react';
import { usePwaInstall, type PwaState } from '../lib/pwa';
import { useOverlayLayer } from '../hooks/useOverlayLayer';

function InstallGuideModal({
  open,
  onClose,
  pwa
}: {
  open: boolean;
  onClose: () => void;
  pwa: PwaState;
}) {
  useOverlayLayer(open, onClose, { lockScroll: true });

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(15, 23, 42, 0.45)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="安装应用到桌面指南"
        className="surface-card rounded-2xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-5 sm:p-6 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
            >
              <MonitorDown className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold leading-snug">安装 ReadBook 到桌面</h3>
              <p className="text-xs text-muted mt-0.5">
                生成独立桌面图标，隐藏浏览器地址栏，享受沉浸式阅读体验
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭安装引导"
            className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-black/5 text-muted hover:text-primary cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {pwa.platform === 'ios' ? (
          <div
            className="rounded-xl p-4 space-y-3 border text-xs leading-relaxed"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="font-semibold text-sm flex items-center gap-1.5">
              <Smartphone className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              <span>iPhone / iPad 添加到主屏幕</span>
            </div>
            <ol className="list-decimal pl-4 space-y-2 text-secondary m-0">
              <li>
                在 Safari 浏览器底部或顶部工具栏点击{' '}
                <span className="inline-flex items-center gap-0.5 font-semibold text-primary">
                  <Share className="w-3.5 h-3.5 inline" /> 分享按钮
                </span>
              </li>
              <li>
                向上滑动菜单，选择 <strong className="text-primary">「添加到主屏幕」</strong>
              </li>
              <li>
                点击右上角 <strong className="text-primary">「添加」</strong>，即可从主屏幕独立打开 ReadBook
              </li>
            </ol>
          </div>
        ) : pwa.platform === 'macos-safari' ? (
          <div
            className="rounded-xl p-4 space-y-2.5 border text-xs leading-relaxed"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="font-semibold text-sm">macOS Safari 添加到程序坞</div>
            <ol className="list-decimal pl-4 space-y-1.5 text-secondary m-0">
              <li>
                点击屏幕顶部菜单栏 <strong className="text-primary">「文件 (File)」</strong>
              </li>
              <li>
                选择 <strong className="text-primary">「添加到程序坞… (Add to Dock…)」</strong> 即可作为独立桌面应用运行
              </li>
            </ol>
          </div>
        ) : (
          <div className="space-y-3">
            <div
              className="rounded-xl p-4 space-y-2.5 border text-xs leading-relaxed"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="font-semibold text-sm">Chrome / Edge 桌面与手机安装方法</div>
              <ol className="list-decimal pl-4 space-y-2 text-secondary m-0">
                <li>
                  <strong>地址栏一键安装：</strong>查看浏览器地址栏右侧是否有{' '}
                  <strong className="text-primary">「安装 ReadBook」图标</strong>（电脑带下载箭头），点击即可安装。
                </li>
                <li>
                  <strong>浏览器菜单创建独立窗口：</strong>点击右上角菜单{' '}
                  <strong className="text-primary">⋮ / ⋯</strong> → 选择{' '}
                  <strong className="text-primary">「投放、保存并共享」（Edge 为「应用」）</strong> →{' '}
                  <strong className="text-primary">「将页面安装为应用」</strong> 或{' '}
                  <strong className="text-primary">「创建快捷方式（勾选在窗口中打开）」</strong>。
                </li>
              </ol>
            </div>

            {!pwa.isSecureContext && (
              <div
                className="rounded-xl p-3 border text-[11px] leading-relaxed text-secondary"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <strong style={{ color: 'var(--accent-primary)' }}>局域网 / IP 访问提示：</strong>
                当前通过非 HTTPS 地址访问，浏览器默认隐藏自动安装弹窗。配置 HTTPS 域名反代后即可解锁「一键直接安装」，或直接使用上方第 2 步「创建快捷方式（勾选在窗口中打开）」获得完全一致的桌面独立窗口体验。
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end pt-1">
          <button type="button" onClick={onClose} className="btn-primary text-xs px-4 py-2">
            我知道了
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function SidebarInstallButton() {
  const pwa = usePwaInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  if (pwa.isStandalone) return null;

  const handleClick = async () => {
    if (pwa.canNativePrompt) {
      const res = await pwa.promptInstall();
      if (res === 'unavailable') {
        setGuideOpen(true);
      }
      return;
    }
    setGuideOpen(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl border text-left cursor-pointer transition-all hover:opacity-95"
        style={{
          backgroundColor: 'var(--accent-soft)',
          borderColor: 'color-mix(in srgb, var(--accent-primary) 28%, transparent)',
          color: 'var(--text-primary)'
        }}
      >
        <div
          className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
          style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-contrast)' }}
        >
          <MonitorDown className="w-3.5 h-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold leading-tight truncate">安装到桌面</div>
          <div className="text-[11px] text-secondary truncate mt-0.5">
            {pwa.canNativePrompt ? '一键生成独立桌面窗口' : '独立窗口 · 隐藏地址栏'}
          </div>
        </div>
      </button>

      <InstallGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} pwa={pwa} />
    </>
  );
}

export function MobileInstallIconButton() {
  const pwa = usePwaInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  if (pwa.isStandalone) return null;

  const handleClick = async () => {
    if (pwa.canNativePrompt) {
      const res = await pwa.promptInstall();
      if (res === 'unavailable') {
        setGuideOpen(true);
      }
      return;
    }
    setGuideOpen(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title="安装到桌面 / 主屏幕"
        aria-label="安装到桌面或主屏幕"
        className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg cursor-pointer transition-colors"
        style={{
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent-primary)'
        }}
      >
        <Download className="w-4 h-4" />
      </button>

      <InstallGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} pwa={pwa} />
    </>
  );
}

export function SettingsInstallCard() {
  const pwa = usePwaInstall();
  const [guideOpen, setGuideOpen] = useState(false);

  const handleClick = async () => {
    if (pwa.canNativePrompt) {
      const res = await pwa.promptInstall();
      if (res === 'unavailable') {
        setGuideOpen(true);
      }
      return;
    }
    setGuideOpen(true);
  };

  return (
    <section className="surface-card rounded-2xl p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <MonitorDown className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold">桌面与手机客户端（PWA 应用安装）</h2>
            <p className="text-xs text-muted">
              将 ReadBook 安装到电脑桌面、任务栏、macOS 程序坞或手机主屏幕，作为独立窗口沉浸阅读
            </p>
          </div>
        </div>

        {pwa.isStandalone ? (
          <span
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>当前已在独立桌面应用中运行</span>
          </span>
        ) : (
          <button type="button" onClick={handleClick} className="btn-primary text-xs">
            {pwa.canNativePrompt ? (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>一键安装到桌面</span>
              </>
            ) : (
              <>
                <MonitorDown className="w-3.5 h-3.5" />
                <span>安装到桌面 / 主屏幕</span>
              </>
            )}
          </button>
        )}
      </div>

      <InstallGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} pwa={pwa} />
    </section>
  );
}
