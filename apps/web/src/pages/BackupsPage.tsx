import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BackupConfigUpdateInput,
  BackupRestoreResult,
  RemoteTestResult
} from '@readbook/shared';
import {
  DatabaseBackup,
  Download,
  Upload,
  Cloud,
  CloudUpload,
  RefreshCw,
  Shield,
  Lock,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Trash2,
  Clock,
  RotateCcw,
  HardDrive,
  Zap
} from 'lucide-react';
import { api } from '../lib/api';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const CRON_PRESETS = [
  { label: '每天凌晨 3:00', expr: '0 3 * * *' },
  { label: '每 12 小时', expr: '0 */12 * * *' },
  { label: '每周日凌晨 3:00', expr: '0 3 * * 0' }
];

function backupConfigFp(fields: {
  provider: 'none' | 'webdav' | 's3';
  scheduleEnabled: boolean;
  cronExpression: string;
  retentionCount: number;
  encryptBackups: boolean;
  davUrl: string;
  davUser: string;
  davPath: string;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3Prefix: string;
  s3AccessKey: string;
  s3ForcePathStyle: boolean;
}): string {
  return JSON.stringify(fields);
}

export function BackupsPage() {
  const queryClient = useQueryClient();
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // Local Export / Restore states
  const [localExportPass, setLocalExportPass] = useState('');
  const [localExporting, setLocalExporting] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePass, setRestorePass] = useState('');
  const [confirmLocalRestore, setConfirmLocalRestore] = useState(false);
  const [localFeedback, setLocalFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Remote Config Form state
  const [provider, setProvider] = useState<'none' | 'webdav' | 's3'>('none');
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [cronExpression, setCronExpression] = useState('0 3 * * *');
  const [retentionCount, setRetentionCount] = useState(7);
  const [encryptBackups, setEncryptBackups] = useState(false);
  const [encryptionPasswordInput, setEncryptionPasswordInput] = useState('');

  // WebDAV fields
  const [davUrl, setDavUrl] = useState('');
  const [davUser, setDavUser] = useState('');
  const [davPassInput, setDavPassInput] = useState('');
  const [davPath, setDavPath] = useState('/ReadBookBackups');

  // S3 fields
  const [s3Endpoint, setS3Endpoint] = useState('');
  const [s3Region, setS3Region] = useState('auto');
  const [s3Bucket, setS3Bucket] = useState('');
  const [s3Prefix, setS3Prefix] = useState('readbook-backups/');
  const [s3AccessKey, setS3AccessKey] = useState('');
  const [s3SecretInput, setS3SecretInput] = useState('');
  const [s3ForcePathStyle, setS3ForcePathStyle] = useState(true);

  const [remoteTestResult, setRemoteTestResult] = useState<RemoteTestResult | null>(null);
  const [remoteFeedback, setRemoteFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmRestoreRemote, setConfirmRestoreRemote] = useState<string | null>(null);
  const [confirmDeleteRemote, setConfirmDeleteRemote] = useState<string | null>(null);
  const [remoteRestorePass, setRemoteRestorePass] = useState('');

  const statusQuery = useQuery({
    queryKey: ['backup-status'],
    queryFn: api.getBackupStatus
  });

  const remoteListQuery = useQuery({
    queryKey: ['remote-backups'],
    queryFn: api.listRemoteBackups,
    enabled: Boolean(statusQuery.data && statusQuery.data.config.provider !== 'none'),
    retry: false
  });

  const syncedConfigRef = useRef('');
  const configFormRef = useRef({
    provider,
    scheduleEnabled,
    cronExpression,
    retentionCount,
    encryptBackups,
    davUrl,
    davUser,
    davPath,
    s3Endpoint,
    s3Region,
    s3Bucket,
    s3Prefix,
    s3AccessKey,
    s3ForcePathStyle
  });
  configFormRef.current = {
    provider,
    scheduleEnabled,
    cronExpression,
    retentionCount,
    encryptBackups,
    davUrl,
    davUser,
    davPath,
    s3Endpoint,
    s3Region,
    s3Bucket,
    s3Prefix,
    s3AccessKey,
    s3ForcePathStyle
  };
  const hasSecretDraftRef = useRef(false);
  hasSecretDraftRef.current = Boolean(
    davPassInput || s3SecretInput || encryptionPasswordInput
  );

  useEffect(() => {
    const cfg = statusQuery.data?.config;
    if (!cfg) return;
    const serverFields = {
      provider: cfg.provider,
      scheduleEnabled: cfg.scheduleEnabled,
      cronExpression: cfg.cronExpression,
      retentionCount: cfg.retentionCount,
      encryptBackups: cfg.encryptBackups,
      davUrl: cfg.webdav.url,
      davUser: cfg.webdav.username,
      davPath: cfg.webdav.remotePath,
      s3Endpoint: cfg.s3.endpoint,
      s3Region: cfg.s3.region,
      s3Bucket: cfg.s3.bucket,
      s3Prefix: cfg.s3.prefix,
      s3AccessKey: cfg.s3.accessKeyId,
      s3ForcePathStyle: cfg.s3.forcePathStyle
    };
    const serverFp = backupConfigFp(serverFields);
    const currentFp = backupConfigFp(configFormRef.current);
    if (
      syncedConfigRef.current === '' ||
      (serverFp !== syncedConfigRef.current &&
        currentFp === syncedConfigRef.current &&
        !hasSecretDraftRef.current)
    ) {
      syncedConfigRef.current = serverFp;
      setProvider(serverFields.provider);
      setScheduleEnabled(serverFields.scheduleEnabled);
      setCronExpression(serverFields.cronExpression);
      setRetentionCount(serverFields.retentionCount);
      setEncryptBackups(serverFields.encryptBackups);
      setDavUrl(serverFields.davUrl);
      setDavUser(serverFields.davUser);
      setDavPath(serverFields.davPath);
      setS3Endpoint(serverFields.s3Endpoint);
      setS3Region(serverFields.s3Region);
      setS3Bucket(serverFields.s3Bucket);
      setS3Prefix(serverFields.s3Prefix);
      setS3AccessKey(serverFields.s3AccessKey);
      setS3ForcePathStyle(serverFields.s3ForcePathStyle);
    }
  }, [statusQuery.data]);

  const buildConfigPayload = (): BackupConfigUpdateInput => ({
    provider,
    scheduleEnabled,
    cronExpression,
    retentionCount,
    encryptBackups,
    encryptionPassword: encryptionPasswordInput.trim() || undefined,
    webdav: {
      url: davUrl.trim(),
      username: davUser.trim(),
      password: davPassInput.trim() || undefined,
      remotePath: davPath.trim() || '/ReadBookBackups'
    },
    s3: {
      endpoint: s3Endpoint.trim(),
      region: s3Region.trim() || 'auto',
      bucket: s3Bucket.trim(),
      prefix: s3Prefix.trim() || 'readbook-backups/',
      accessKeyId: s3AccessKey.trim(),
      secretAccessKey: s3SecretInput.trim() || undefined,
      forcePathStyle: s3ForcePathStyle
    }
  });

  const invalidateEverythingAfterRestore = (res: BackupRestoreResult, sourceLabel: string) => {
    queryClient.invalidateQueries();
    setLocalFeedback({
      type: 'ok',
      text: `${sourceLabel}恢复成功！已还原 ${res.restoredBooksCount} 本书籍、${res.restoredVocabCount} 条词组记录（已自动保存恢复前回滚快照：${res.rollbackFilename || 'local'}）。`
    });
  };

  const saveConfigMutation = useMutation({
    mutationFn: api.updateBackupConfig,
    onSuccess: (res) => {
      const cfg = res.config;
      const savedFields = {
        provider: cfg.provider,
        scheduleEnabled: cfg.scheduleEnabled,
        cronExpression: cfg.cronExpression,
        retentionCount: cfg.retentionCount,
        encryptBackups: cfg.encryptBackups,
        davUrl: cfg.webdav.url,
        davUser: cfg.webdav.username,
        davPath: cfg.webdav.remotePath,
        s3Endpoint: cfg.s3.endpoint,
        s3Region: cfg.s3.region,
        s3Bucket: cfg.s3.bucket,
        s3Prefix: cfg.s3.prefix,
        s3AccessKey: cfg.s3.accessKeyId,
        s3ForcePathStyle: cfg.s3.forcePathStyle
      };
      syncedConfigRef.current = backupConfigFp(savedFields);
      setProvider(savedFields.provider);
      setScheduleEnabled(savedFields.scheduleEnabled);
      setCronExpression(savedFields.cronExpression);
      setRetentionCount(savedFields.retentionCount);
      setEncryptBackups(savedFields.encryptBackups);
      setDavUrl(savedFields.davUrl);
      setDavUser(savedFields.davUser);
      setDavPath(savedFields.davPath);
      setS3Endpoint(savedFields.s3Endpoint);
      setS3Region(savedFields.s3Region);
      setS3Bucket(savedFields.s3Bucket);
      setS3Prefix(savedFields.s3Prefix);
      setS3AccessKey(savedFields.s3AccessKey);
      setS3ForcePathStyle(savedFields.s3ForcePathStyle);
      queryClient.setQueryData(['backup-status'], res.status);
      setDavPassInput('');
      setS3SecretInput('');
      setEncryptionPasswordInput('');
      setRemoteFeedback({ type: 'ok', text: '远程备份与定时策略配置已加密保存' });
      if (res.config.provider !== 'none') {
        queryClient.invalidateQueries({ queryKey: ['remote-backups'] });
      }
    },
    onError: (err) => {
      setRemoteFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '保存配置失败'
      });
    }
  });

  const testRemoteMutation = useMutation({
    mutationFn: () => api.testRemoteBackup(buildConfigPayload()),
    onSuccess: (res) => {
      setRemoteTestResult(res);
    },
    onError: (err) => {
      setRemoteTestResult({
        ok: false,
        provider: provider === 's3' ? 's3' : 'webdav',
        message: err instanceof Error ? err.message : '测试远程连接失败'
      });
    }
  });

  const runRemoteNowMutation = useMutation({
    mutationFn: api.runRemoteBackupNow,
    onSuccess: (res) => {
      queryClient.setQueryData(['backup-status'], res.status);
      queryClient.invalidateQueries({ queryKey: ['remote-backups'] });
      setRemoteFeedback({
        type: 'ok',
        text: `远程备份上传成功：${res.record.filename}（${formatBytes(res.record.sizeBytes)}）${
          res.prunedCount > 0 ? `，已自动清理 ${res.prunedCount} 份旧备份` : ''
        }`
      });
    },
    onError: (err) => {
      setRemoteFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '远程备份失败'
      });
    }
  });

  const restoreLocalMutation = useMutation({
    mutationFn: ({ file, password }: { file: File; password?: string }) =>
      api.restoreLocalBackup(file, password),
    onSuccess: (res) => {
      setConfirmLocalRestore(false);
      setRestoreFile(null);
      setRestorePass('');
      invalidateEverythingAfterRestore(res, '本地备份');
    },
    onError: (err) => {
      setConfirmLocalRestore(false);
      setLocalFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '恢复失败'
      });
    }
  });

  const restoreRemoteMutation = useMutation({
    mutationFn: api.restoreRemoteBackup,
    onSuccess: (res) => {
      setConfirmRestoreRemote(null);
      setRemoteRestorePass('');
      setRemoteFeedback({
        type: 'ok',
        text: `远程恢复成功！已还原 ${res.restoredBooksCount} 本书籍与 ${res.restoredVocabCount} 条词组记录（恢复前回滚包：${res.rollbackFilename || '已保存'}）。`
      });
      queryClient.invalidateQueries();
    },
    onError: (err) => {
      setRemoteFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '远程恢复失败'
      });
    }
  });

  const deleteRemoteMutation = useMutation({
    mutationFn: api.deleteRemoteBackup,
    onSuccess: () => {
      setConfirmDeleteRemote(null);
      queryClient.invalidateQueries({ queryKey: ['remote-backups'] });
    },
    onError: (err) => {
      setConfirmDeleteRemote(null);
      setRemoteFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '删除远程备份失败'
      });
    }
  });

  const handleLocalExport = async () => {
    setLocalExporting(true);
    setLocalFeedback(null);
    try {
      const { filename, blob } = await api.exportLocalBackup(localExportPass);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      queryClient.invalidateQueries({ queryKey: ['backup-status'] });
      setLocalFeedback({
        type: 'ok',
        text: `已导出一致性快照：${filename}（${formatBytes(blob.size)}）`
      });
    } catch (err) {
      setLocalFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : '导出失败'
      });
    } finally {
      setLocalExporting(false);
    }
  };

  const status = statusQuery.data;
  const savedCfg = status?.config;

  return (
    <div className="space-y-7 pb-12">
      {/* Header */}
      <header className="space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">SQLite 本地与远程备份恢复</h1>
        <p className="text-sm text-secondary">
          采用 SQLite 在线一致性快照（<code>VACUUM INTO</code>）打包数据库、原书文件与 SHA-256 校验清单，支持 AES-256-GCM 加密及 WebDAV / S3 定时远程备份。
        </p>
      </header>

      {/* Top Status Strip */}
      <div className="grid sm:grid-cols-3 gap-4">
        <div className="surface-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <HardDrive className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            <span>SQLite 数据库与书籍资源</span>
          </div>
          <div className="text-xl font-bold">
            {status ? formatBytes(status.dbSizeBytes) : '...'}
          </div>
          <div className="text-[11px] text-muted">
            已存储原书/封面附件：{status?.booksFilesCount ?? 0} 个文件
          </div>
        </div>

        <div className="surface-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            <span>远程备份渠道</span>
          </div>
          <div className="text-xl font-bold uppercase">
            {savedCfg?.provider === 'webdav'
              ? 'WebDAV'
              : savedCfg?.provider === 's3'
                ? 'S3 兼容'
                : '仅本地'}
          </div>
          <div className="text-[11px] text-muted">
            {savedCfg?.encryptBackups ? '已开启 AES-256-GCM 端到端加密' : '未启用归档加密'}
          </div>
        </div>

        <div className="surface-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            <Clock className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            <span>定时自动备份</span>
          </div>
          <div
            className="text-xl font-bold"
            style={{
              color: status?.schedulerActive ? 'var(--accent-primary)' : 'var(--text-secondary)'
            }}
          >
            {status?.schedulerActive ? '运行中' : '未开启'}
          </div>
          <div className="text-[11px] text-muted">
            {status?.schedulerActive
              ? `Cron: ${savedCfg?.cronExpression} · 保留 ${savedCfg?.retentionCount} 份`
              : '可在下方开启每日/每周定时上传'}
          </div>
        </div>
      </div>

      {/* Section 1: Local Backup & Restore */}
      <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <DatabaseBackup className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold m-0">本地一键导出与安全恢复</h2>
            <p className="text-xs text-muted m-0">
              恢复前自动校验 SHA-256 与数据库完整性，并在服务器留存一份本地回滚点
            </p>
          </div>
        </div>

        <div className="grid md:grid-cols-2 gap-5">
          {/* Export Card */}
          <div
            className="rounded-2xl p-4 border space-y-3"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-sm font-semibold">导出当前全部数据</div>
            <p className="text-xs text-secondary m-0 leading-relaxed">
              包含全部书籍章节、AI 意群缓存、手动切分、词组本 SM-2 进度、训练打卡与系统设置。
            </p>
            <div className="space-y-1">
              <label htmlFor="local-exp-pass" className="block text-[11px] text-muted">
                可选：设置一次性 AES-256 加密密码（留空导出明文 .zip）
              </label>
              <input
                id="local-exp-pass"
                type="password"
                value={localExportPass}
                onChange={(e) => setLocalExportPass(e.target.value)}
                placeholder="选填加密密码..."
                className="input-editorial py-1.5 text-xs"
              />
            </div>
            <button
              type="button"
              disabled={localExporting}
              onClick={handleLocalExport}
              className="btn-primary w-full"
            >
              {localExporting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>
                {localExportPass.trim() ? '导出加密备份 (.rdbak)' : '一键导出完整备份 (.zip)'}
              </span>
            </button>
          </div>

          {/* Restore Card */}
          <div
            className="rounded-2xl p-4 border space-y-3"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-sm font-semibold">上传备份归档并恢复</div>
            <input
              ref={restoreInputRef}
              type="file"
              accept=".zip,.rdbak"
              className="hidden"
              onChange={(e) => {
                setConfirmLocalRestore(false);
                setRestoreFile(e.target.files?.[0] ?? null);
              }}
            />
            <button
              type="button"
              onClick={() => restoreInputRef.current?.click()}
              className="w-full rounded-xl border border-dashed py-3 px-3 text-xs text-secondary hover:border-teal-700 cursor-pointer transition-colors"
              style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-surface)' }}
            >
              {restoreFile
                ? `已选择：${restoreFile.name} (${formatBytes(restoreFile.size)})`
                : '点击选择 .zip 或加密 .rdbak 备份文件'}
            </button>

            <input
              type="password"
              aria-label="备份解密密码"
              value={restorePass}
              onChange={(e) => setRestorePass(e.target.value)}
              placeholder="若为加密 .rdbak 备份，请填写解密密码"
              className="input-editorial py-1.5 text-xs"
            />

            {confirmLocalRestore && restoreFile ? (
              <div
                className="rounded-xl p-3 border space-y-2.5 text-xs"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--tone-danger)'
                }}
              >
                <div className="leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                  恢复将覆盖当前本地书库、阅读进度与词组记录，确认继续？
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={restoreLocalMutation.isPending}
                    onClick={() => {
                      setLocalFeedback(null);
                      restoreLocalMutation.mutate({ file: restoreFile, password: restorePass });
                    }}
                    className="btn-primary py-1.5 px-3 text-xs"
                  >
                    {restoreLocalMutation.isPending ? '恢复中...' : '确认覆盖恢复'}
                  </button>
                  <button
                    type="button"
                    disabled={restoreLocalMutation.isPending}
                    onClick={() => setConfirmLocalRestore(false)}
                    className="btn-secondary py-1.5 px-3 text-xs"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={!restoreFile || restoreLocalMutation.isPending}
                onClick={() => {
                  if (!restoreFile) return;
                  setLocalFeedback(null);
                  setConfirmLocalRestore(true);
                }}
                className="btn-secondary w-full"
              >
                {restoreLocalMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Upload className="w-4 h-4" />
                )}
                <span>校验并覆盖恢复（自动留存回滚点）</span>
              </button>
            )}
          </div>
        </div>

        {localFeedback && (
          <div
            className={`rounded-xl p-3.5 text-xs border flex items-center gap-2 ${
              localFeedback.type === 'ok'
                ? 'border-teal-700/30 bg-teal-700/10'
                : 'border-red-500/30 bg-red-500/10 text-red-600'
            }`}
          >
            {localFeedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{localFeedback.text}</span>
          </div>
        )}
      </section>

      {/* Section 2: Remote Backup Settings (WebDAV / S3) */}
      <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent-primary)' }}
          >
            <CloudUpload className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold m-0">远程备份配置与定时调度</h2>
            <p className="text-xs text-muted m-0">
              原生支持 WebDAV（坚果云 / 群晖 / 飞牛 / Alist / Nextcloud）与 S3 兼容存储（Cloudflare R2 / 阿里云 OSS / MinIO）
            </p>
          </div>
        </div>

        {/* Provider Tabs */}
        <div
          className="grid grid-cols-3 gap-1.5 p-1 rounded-xl max-w-lg"
          style={{ backgroundColor: 'var(--bg-subtle)' }}
        >
          {(
            [
              { id: 'none', label: '不启用远程' },
              { id: 'webdav', label: 'WebDAV' },
              { id: 's3', label: 'S3 兼容存储' }
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setProvider(p.id);
                setRemoteTestResult(null);
              }}
              className="py-2 rounded-lg text-xs font-semibold cursor-pointer transition-colors"
              style={
                provider === p.id
                  ? {
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--accent-primary)',
                      boxShadow: '0 1px 2px rgba(0,0,0,0.06)'
                    }
                  : { color: 'var(--text-secondary)' }
              }
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* WebDAV Config Fields */}
        {provider === 'webdav' && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setDavUrl('https://dav.jianguoyun.com/dav');
                  setDavPath('/ReadBookBackups');
                }}
                className="px-2.5 py-1 rounded-full border cursor-pointer text-secondary hover:text-primary"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                填入坚果云模板
              </button>
              <button
                type="button"
                onClick={() => {
                  setDavUrl('http://127.0.0.1:5244/dav');
                  setDavPath('/ReadBookBackups');
                }}
                className="px-2.5 py-1 rounded-full border cursor-pointer text-secondary hover:text-primary"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
              >
                填入 Alist / OpenList 模板
              </button>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="dav-url" className="block text-xs font-medium text-secondary">
                  WebDAV 服务器地址
                </label>
                <input
                  id="dav-url"
                  type="url"
                  value={davUrl}
                  onChange={(e) => setDavUrl(e.target.value)}
                  placeholder="https://dav.jianguoyun.com/dav"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="dav-path" className="block text-xs font-medium text-secondary">
                  远程备份目录
                </label>
                <input
                  id="dav-path"
                  type="text"
                  value={davPath}
                  onChange={(e) => setDavPath(e.target.value)}
                  placeholder="/ReadBookBackups"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="dav-user" className="block text-xs font-medium text-secondary">
                  账号 / 用户名
                </label>
                <input
                  id="dav-user"
                  type="text"
                  value={davUser}
                  onChange={(e) => setDavUser(e.target.value)}
                  placeholder="your@email.com"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <label htmlFor="dav-pass" className="text-xs font-medium text-secondary">
                    应用专用密码
                  </label>
                  {savedCfg?.webdav.hasPassword && (
                    <span className="text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                      已加密保存
                    </span>
                  )}
                </div>
                <input
                  id="dav-pass"
                  type="password"
                  value={davPassInput}
                  onChange={(e) => setDavPassInput(e.target.value)}
                  placeholder={savedCfg?.webdav.hasPassword ? '留空保持当前密码' : '输入 WebDAV 密码'}
                  className="input-editorial"
                />
              </div>
            </div>
          </div>
        )}

        {/* S3 Config Fields */}
        {provider === 's3' && (
          <div className="space-y-4">
            <div className="grid md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="s3-endpoint" className="block text-xs font-medium text-secondary">
                  Endpoint URL（R2 / OSS / MinIO 必填，AWS 可留空）
                </label>
                <input
                  id="s3-endpoint"
                  type="url"
                  value={s3Endpoint}
                  onChange={(e) => setS3Endpoint(e.target.value)}
                  placeholder="https://<accountid>.r2.cloudflarestorage.com"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="s3-bucket" className="block text-xs font-medium text-secondary">
                  Bucket 桶名称
                </label>
                <input
                  id="s3-bucket"
                  type="text"
                  value={s3Bucket}
                  onChange={(e) => setS3Bucket(e.target.value)}
                  placeholder="readbook-backups"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="s3-region" className="block text-xs font-medium text-secondary">
                  Region（Cloudflare R2 填 auto）
                </label>
                <input
                  id="s3-region"
                  type="text"
                  value={s3Region}
                  onChange={(e) => setS3Region(e.target.value)}
                  placeholder="auto"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="s3-prefix" className="block text-xs font-medium text-secondary">
                  对象路径前缀
                </label>
                <input
                  id="s3-prefix"
                  type="text"
                  value={s3Prefix}
                  onChange={(e) => setS3Prefix(e.target.value)}
                  placeholder="readbook-backups/"
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="s3-ak" className="block text-xs font-medium text-secondary">
                  Access Key ID
                </label>
                <input
                  id="s3-ak"
                  type="text"
                  value={s3AccessKey}
                  onChange={(e) => setS3AccessKey(e.target.value)}
                  placeholder="AKIA..."
                  className="input-editorial"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <label htmlFor="s3-sk" className="text-xs font-medium text-secondary">
                    Secret Access Key
                  </label>
                  {savedCfg?.s3.hasSecretAccessKey && (
                    <span className="text-[11px]" style={{ color: 'var(--accent-primary)' }}>
                      已加密保存
                    </span>
                  )}
                </div>
                <input
                  id="s3-sk"
                  type="password"
                  value={s3SecretInput}
                  onChange={(e) => setS3SecretInput(e.target.value)}
                  placeholder={savedCfg?.s3.hasSecretAccessKey ? '留空保持当前密钥' : '输入 Secret Key'}
                  className="input-editorial"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={s3ForcePathStyle}
                onChange={(e) => setS3ForcePathStyle(e.target.checked)}
                className="accent-teal-700 w-4 h-4 cursor-pointer"
              />
              <span>启用 Path-Style 访问（MinIO / R2 / 自建 S3 推荐开启）</span>
            </label>
          </div>
        )}

        {/* Encryption & Schedule Strategy */}
        {provider !== 'none' && (
          <div
            className="rounded-2xl p-4 border space-y-4"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="grid md:grid-cols-2 gap-4">
              {/* Encryption */}
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={encryptBackups}
                    onChange={(e) => setEncryptBackups(e.target.checked)}
                    className="accent-teal-700 w-4 h-4 cursor-pointer"
                  />
                  <Shield className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                  <span>上传远程前进行 AES-256-GCM 加密（保护 API Key）</span>
                </label>
                {encryptBackups && (
                  <div className="space-y-1">
                    <input
                      type="password"
                      aria-label="远程备份加密密码"
                      value={encryptionPasswordInput}
                      onChange={(e) => setEncryptionPasswordInput(e.target.value)}
                      placeholder={
                        savedCfg?.hasEncryptionPassword
                          ? '已设置加密密码（留空保持不变）'
                          : '请设置远程备份加密密码（请牢记！）'
                      }
                      className="input-editorial py-1.5 text-xs"
                    />
                  </div>
                )}
              </div>

              {/* Retention Count */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs font-medium text-secondary">
                  <span>远程最大保留份数（自动轮转清理旧备份）</span>
                  <span className="font-bold">{retentionCount} 份</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={30}
                  value={retentionCount}
                  onChange={(e) => setRetentionCount(Number(e.target.value))}
                  className="w-full accent-teal-700 cursor-pointer"
                />
              </div>
            </div>

            {/* Cron Schedule */}
            <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                  className="accent-teal-700 w-4 h-4 cursor-pointer"
                />
                <Clock className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                <span>开启定时自动远程备份</span>
              </label>

              {scheduleEnabled && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {CRON_PRESETS.map((cp) => (
                    <button
                      key={cp.expr}
                      type="button"
                      onClick={() => setCronExpression(cp.expr)}
                      className="px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer"
                      style={{
                        borderColor:
                          cronExpression === cp.expr ? 'var(--accent-primary)' : 'var(--border-subtle)',
                        backgroundColor:
                          cronExpression === cp.expr ? 'var(--accent-soft)' : 'var(--bg-surface)'
                      }}
                    >
                      {cp.label}
                    </button>
                  ))}
                  <input
                    type="text"
                    value={cronExpression}
                    onChange={(e) => setCronExpression(e.target.value)}
                    placeholder="0 3 * * *"
                    className="input-editorial py-1 text-xs w-36 font-reading-mono"
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={saveConfigMutation.isPending}
            onClick={() => {
              setRemoteFeedback(null);
              saveConfigMutation.mutate(buildConfigPayload());
            }}
            className="btn-primary"
          >
            {saveConfigMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            <span>保存备份配置</span>
          </button>

          {provider !== 'none' && (
            <>
              <button
                type="button"
                disabled={testRemoteMutation.isPending}
                onClick={() => testRemoteMutation.mutate()}
                className="btn-secondary"
              >
                {testRemoteMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Zap className="w-4 h-4" />
                )}
                <span>测试远程连接</span>
              </button>

              <button
                type="button"
                disabled={runRemoteNowMutation.isPending || savedCfg?.provider === 'none'}
                onClick={() => {
                  setRemoteFeedback(null);
                  runRemoteNowMutation.mutate();
                }}
                className="btn-secondary"
              >
                {runRemoteNowMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CloudUpload className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                )}
                <span>立即远程备份一次</span>
              </button>
            </>
          )}
        </div>

        {remoteTestResult && (
          <div
            className={`rounded-xl p-3 text-xs border flex items-center gap-2 ${
              remoteTestResult.ok
                ? 'border-teal-700/30 bg-teal-700/10'
                : 'border-red-500/30 bg-red-500/10 text-red-600'
            }`}
          >
            {remoteTestResult.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{remoteTestResult.message}</span>
          </div>
        )}

        {remoteFeedback && (
          <div
            className={`rounded-xl p-3 text-xs border flex items-center gap-2 ${
              remoteFeedback.type === 'ok'
                ? 'border-teal-700/30 bg-teal-700/10'
                : 'border-red-500/30 bg-red-500/10 text-red-600'
            }`}
          >
            {remoteFeedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{remoteFeedback.text}</span>
          </div>
        )}
      </section>

      {/* Section 3: Remote Backup Versions Browser & One-Click Restore */}
      {savedCfg && savedCfg.provider !== 'none' && (
        <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold m-0">
                远程历史备份版本（{savedCfg.provider.toUpperCase()}）
              </h2>
              <p className="text-xs text-muted m-0">
                支持跨容器/跨设备直接拉取指定版本一键恢复（自动保留恢复前回滚点）
              </p>
            </div>
            <button
              type="button"
              disabled={remoteListQuery.isFetching}
              onClick={() => remoteListQuery.refetch()}
              className="btn-secondary py-1.5 px-3 text-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${remoteListQuery.isFetching ? 'animate-spin' : ''}`} />
              <span>刷新列表</span>
            </button>
          </div>

          {remoteListQuery.isError ? (
            <div className="text-xs text-red-600 bg-red-500/10 rounded-xl p-3">
              无法读取远程目录：{remoteListQuery.error instanceof Error ? remoteListQuery.error.message : '连接失败'}
            </div>
          ) : (remoteListQuery.data?.files.length ?? 0) === 0 ? (
            <div className="text-xs text-muted py-4">
              远程目录暂无 ReadBook 备份文件，点击上方「立即远程备份一次」即可上传首份快照。
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {remoteListQuery.data!.files.map((file) => {
                const isConfirming = confirmRestoreRemote === file.filename;
                const isConfirmingDelete = confirmDeleteRemote === file.filename;
                return (
                  <div key={file.filename} className="py-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        {file.encrypted && (
                          <Lock
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: 'var(--accent-primary)' }}
                          />
                        )}
                        <span className="font-reading-mono font-medium truncate">
                          {file.filename}
                        </span>
                        <span className="text-muted shrink-0">{formatBytes(file.sizeBytes)}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <span className="text-[11px] text-muted hidden sm:inline">
                          {new Date(file.lastModified).toLocaleString()}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteRemote(null);
                            setRemoteRestorePass('');
                            setConfirmRestoreRemote(isConfirming ? null : file.filename);
                          }}
                          className="btn-secondary min-h-8 py-1 px-2.5 text-xs"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>从此版本恢复</span>
                        </button>
                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={deleteRemoteMutation.isPending}
                              onClick={() => {
                                setRemoteFeedback(null);
                                deleteRemoteMutation.mutate(file.filename);
                              }}
                              className="min-h-8 px-2 py-1 rounded-lg text-xs font-semibold hover:bg-red-500/10 cursor-pointer whitespace-nowrap disabled:opacity-50"
                              style={{ color: 'var(--tone-danger)' }}
                            >
                              {deleteRemoteMutation.isPending ? '删除中...' : '确认删除'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteRemote(null)}
                              className="min-h-8 px-2 py-1 rounded-lg text-xs text-muted hover:text-primary hover:bg-black/5 cursor-pointer whitespace-nowrap"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={deleteRemoteMutation.isPending}
                            onClick={() => {
                              setConfirmRestoreRemote(null);
                              setConfirmDeleteRemote(file.filename);
                            }}
                            title="删除此远程备份"
                            aria-label={`删除远程备份 ${file.filename}`}
                            className="min-w-8 min-h-8 inline-flex items-center justify-center p-1.5 rounded-lg text-muted hover:text-red-600 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isConfirming && (
                      <div
                        className="rounded-xl p-3 border flex flex-wrap items-center justify-between gap-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--tone-danger)'
                        }}
                      >
                        <span className="text-secondary leading-relaxed min-w-0">
                          从 <strong className="break-all">{file.filename}</strong> 恢复将覆盖当前本地书库、阅读进度与词组记录，确认继续？
                        </span>
                        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                          {file.encrypted && (
                            <input
                              type="password"
                              aria-label="远程备份解密密码"
                              value={remoteRestorePass}
                              onChange={(e) => setRemoteRestorePass(e.target.value)}
                              placeholder="解密密码（留空用已保存密码）"
                              className="input-editorial py-1 text-xs w-full sm:w-48"
                            />
                          )}
                          <button
                            type="button"
                            disabled={restoreRemoteMutation.isPending}
                            onClick={() =>
                              restoreRemoteMutation.mutate({
                                filename: file.filename,
                                encryptionPassword: remoteRestorePass.trim() || undefined
                              })
                            }
                            className="btn-primary min-h-8 py-1 px-3 text-xs whitespace-nowrap"
                          >
                            {restoreRemoteMutation.isPending ? '恢复中...' : '确认覆盖恢复'}
                          </button>
                          <button
                            type="button"
                            disabled={restoreRemoteMutation.isPending}
                            onClick={() => setConfirmRestoreRemote(null)}
                            className="btn-secondary min-h-8 py-1 px-3 text-xs whitespace-nowrap"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Section 4: Backup History Audit Log */}
      <section className="surface-card rounded-2xl p-4 sm:p-6 space-y-3.5">
        <h2 className="text-base font-semibold m-0">最近备份记录</h2>
        {!status || status.records.length === 0 ? (
          <div className="text-xs text-muted py-3">暂无备份记录。</div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {status.records.map((rec) => (
              <div
                key={rec.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase whitespace-nowrap shrink-0"
                    style={{
                      backgroundColor:
                        rec.status === 'success' ? 'var(--accent-soft)' : 'rgba(239,68,68,0.12)',
                      color: rec.status === 'success' ? 'var(--accent-primary)' : 'var(--tone-danger)'
                    }}
                  >
                    {rec.target} · {rec.status === 'success' ? '成功' : '失败'}
                  </span>
                  <span className="font-reading-mono truncate">{rec.filename}</span>
                  {rec.encrypted && <Lock className="w-3 h-3 text-muted shrink-0" />}
                </div>
                <div className="flex items-center gap-3 text-muted shrink-0">
                  <span>{formatBytes(rec.sizeBytes)}</span>
                  <span>{rec.createdAt}</span>
                </div>
                {rec.errorMessage && (
                  <div className="w-full text-[11px] text-red-600">{rec.errorMessage}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
