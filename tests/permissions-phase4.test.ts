/**
 * Phase 4.7 — §36 permissions.
 *
 * Notifications: the request API returns the full outcome instead of
 * a boolean. The native bridge can't run here, so the unsupported
 * path is tested directly and the wiring via source guards.
 * (Health Connect grant tests were removed with the integration
 * itself in the v1 scope decision, 2026-12-14.)
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { requestLocalNotificationPermission } from '@/lib/local-notifications';

describe('§36 notification request states', () => {
  it('on web (not native) the request reports unsupported-web, not false', async () => {
    await expect(requestLocalNotificationPermission()).resolves.toBe('unsupported-web');
  });
});

describe('§36 wiring (source guards)', () => {
  it('the reminder modal branches on the full state', () => {
    const modal = readFileSync('src/components/ReminderCenterModal.tsx', 'utf8');
    expect(modal).toContain("result === 'dismissed'");
    const ln = readFileSync('src/lib/local-notifications.ts', 'utf8');
    expect(ln).toContain('Promise<LocalNotificationRequestResult>');
    expect(ln).not.toContain('Promise<boolean> {\n  if (!isNativeApp()) return false;\n  try {\n    const plugin = await loadPlugin();\n    const status = await plugin.requestPermissions();');
  });
});
