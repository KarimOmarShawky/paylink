import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';

describe('reconciliation event deduplication migration', () => {
  it('creates a durable event ID store with a unique primary key', () => {
    const sql = readFileSync(join(__dirname, '../../lib/migrations/012_reconciliation_processed_events.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS reconciliation_processed_events');
    expect(sql).toMatch(/event_id\s+UUID\s+PRIMARY KEY/i);
    expect(sql).toMatch(/processed_at\s+TIMESTAMPTZ/i);
  });
});
