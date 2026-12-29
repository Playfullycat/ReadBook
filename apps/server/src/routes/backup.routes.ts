import { Hono } from 'hono';
import { backupConfigUpdateSchema, remoteRestoreSchema } from '@readbook/shared';
import type { BackupService } from '../services/backup.service.js';

const MAX_RESTORE_BYTES = 250 * 1024 * 1024; // 250 MB

export function createBackupRoutes(backupService: BackupService): Hono {
  const app = new Hono();

  app.get('/status', (c) => {
    return c.json(backupService.getStatus());
  });

  app.put('/config', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = backupConfigUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '备份配置参数无效' }, 400);
    }

    try {
      const config = backupService.updateConfig(parsed.data);
      return c.json({ config, status: backupService.getStatus() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '保存备份配置失败' }, 400);
    }
  });

  app.post('/test-remote', async (c) => {
    const body = await c.req.json().catch(() => null);
    let draft = undefined;
    if (body !== null && body !== undefined) {
      if (typeof body !== 'object' || Array.isArray(body)) {
        return c.json({ ok: false, provider: 'webdav', message: '远程备份测试参数无效' }, 400);
      }
      if (Object.keys(body).length > 0) {
        const parsed = backupConfigUpdateSchema.safeParse(body);
        if (!parsed.success) {
          return c.json(
            {
              ok: false,
              provider: 'webdav',
              message: parsed.error.issues[0]?.message || '远程备份测试参数无效'
            },
            400
          );
        }
        draft = parsed.data;
      }
    }

    const result = await backupService.testRemoteConnection(draft);
    return c.json(result, result.ok ? 200 : 502);
  });

  app.post('/local/export', async (c) => {
    const rawBody = await c.req.json().catch(() => ({}));
    const body =
      rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
        ? (rawBody as { encryptionPassword?: unknown })
        : {};
    const password =
      typeof body.encryptionPassword === 'string' ? body.encryptionPassword : undefined;
    try {
      const exported = await backupService.exportLocalBackup(password);
      return new Response(new Uint8Array(exported.buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${exported.filename}"`,
          'X-Backup-Filename': exported.filename,
          'X-Backup-Sha256': exported.sha256
        }
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '导出备份失败' }, 500);
    }
  });

  app.post('/local/restore', async (c) => {
    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_RESTORE_BYTES + 2 * 1024 * 1024) {
        return c.json({ error: '备份文件超过 250MB 限制' }, 413);
      }
    }

    const form = await c.req.formData().catch(() => null);
    if (!form) {
      return c.json({ error: '请使用 multipart/form-data 上传备份文件' }, 400);
    }

    const fileEntry = form.get('file');
    if (!(fileEntry instanceof File) || fileEntry.size === 0) {
      return c.json({ error: '请选择有效的备份归档文件（.zip 或 .rdbak）' }, 400);
    }
    if (fileEntry.size > MAX_RESTORE_BYTES) {
      return c.json({ error: '备份文件超过 250MB 限制' }, 413);
    }

    const passwordRaw = form.get('encryptionPassword');
    const password = typeof passwordRaw === 'string' ? passwordRaw : undefined;
    const buffer = Buffer.from(await fileEntry.arrayBuffer());

    try {
      const result = await backupService.restoreFromBuffer(buffer, password);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '恢复备份失败' }, 400);
    }
  });

  app.post('/remote/now', async (c) => {
    try {
      const result = await backupService.runRemoteBackup();
      return c.json({ ...result, status: backupService.getStatus() }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '远程备份失败' }, 400);
    }
  });

  app.get('/remote/list', async (c) => {
    try {
      const files = await backupService.listRemoteBackups();
      return c.json({ files });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '获取远程备份列表失败' }, 400);
    }
  });

  app.post('/remote/restore', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = remoteRestoreSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message || '恢复参数无效' }, 400);
    }

    try {
      const result = await backupService.restoreFromRemote(
        parsed.data.filename,
        parsed.data.encryptionPassword
      );
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '远程恢复失败' }, 400);
    }
  });

  app.delete('/remote/:filename', async (c) => {
    try {
      await backupService.deleteRemoteBackup(c.req.param('filename'));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : '删除远程备份失败' }, 400);
    }
  });

  return app;
}
