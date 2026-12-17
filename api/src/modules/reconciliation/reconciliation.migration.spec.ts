import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from '@jest/globals';

describe('reconciliation event migration 012', () => {
  const sql = readFileSync(
    join(__dirname, '../../lib/migrations/012_reconciliation_processed_events.sql'),
    'utf8',
  );

  it('creates the durable settlement intake record', () => {
    expect(sql).toContain(
      'CREATE TABLE IF NOT EXISTS reconciliation_settlement_events',
    );
    expect(sql).toMatch(/event_id\s+UUID\s+PRIMARY KEY/i);
    expect(sql).toMatch(/uploaded_by\s+UUID\s+NOT NULL\s+REFERENCES users\(id\)/i);
    expect(sql).toMatch(/uploaded_by_role\s+TEXT\s+NOT NULL/i);
    expect(sql).toMatch(/settlement\s+JSONB\s+NOT NULL/i);
    expect(sql).toMatch(/published_at\s+TIMESTAMPTZ/i);
  });

  it('creates the durable processed-event dedupe store', () => {
    expect(sql).toContain(
      'CREATE TABLE IF NOT EXISTS reconciliation_processed_events',
    );
    expect(sql).toMatch(/processed_at\s+TIMESTAMPTZ/i);
  });

  it('has no byte-order mark', () => {
    expect(sql.charCodeAt(0)).not.toBe(0xfeff);
  });
});
