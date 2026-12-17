import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';

const migrationsDir = join(__dirname, '../../lib/migrations');

function migration(name: string): string {
  return readFileSync(join(migrationsDir, name), 'utf8');
}

describe('notification dedupe migration (FR-22)', () => {
  it('keeps the merged 007 migration free of the dedupe index', () => {
    expect(migration('007_notification.sql')).not.toContain(
      'uq_notifications_payment_event_channel',
    );
  });

  it('adds the index in 011 after removing existing duplicates', () => {
    const sql = migration('011_notification_dedupe_index.sql');

    // Safe when the short-lived modified 007 already created the index.
    expect(sql).toContain(
      'DROP INDEX IF EXISTS uq_notifications_payment_event_channel',
    );
    expect(sql).toContain('ROW_NUMBER() OVER');
    expect(sql).toContain('PARTITION BY payment_id, event_type, channel');
    expect(sql).toContain('duplicate_rank > 1');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX uq_notifications_payment_event_channel',
    );
    expect(sql).toContain(
      'ON notifications (payment_id, event_type, channel)',
    );
    expect(sql).toContain('WHERE payment_id IS NOT NULL');
    // Dedupe must happen before the unique index is created.
    expect(sql.indexOf('DELETE FROM notifications')).toBeLessThan(
      sql.indexOf('CREATE UNIQUE INDEX'),
    );
  });
});
