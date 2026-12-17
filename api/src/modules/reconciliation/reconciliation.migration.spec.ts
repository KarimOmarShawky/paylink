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

  it('adds outbox, report source and biller mismatch support', () => {
    expect(sql).toMatch(/publish_attempts\s+INTEGER/i);
    expect(sql).toMatch(/next_publish_attempt_at\s+TIMESTAMPTZ/i);
    expect(sql).toContain('source_event_id');
    expect(sql).toContain('resolved_count');
    expect(sql).toContain("'biller_mismatch'");
    expect(sql).toContain('Migration 012:');
    expect(sql).toContain('uq_reconciliation_reports_source_event');
    expect(sql).toContain('file_fingerprint');
    expect(sql).toContain(
      'uq_reconciliation_settlement_file_fingerprint',
    );
    expect(sql).toContain('publish_dead_at');
    expect(sql).toContain('last_publish_error');
  });

  it('validates partial-table structure instead of trusting it', () => {
    expect(sql).toContain('must be NOT NULL');
    expect(sql).toContain('PRIMARY KEY (event_id, reference)');
    expect(sql).toContain(
      'FOREIGN KEY (source_event_id) REFERENCES reconciliation_settlement_events(event_id)',
    );
    expect(sql).toContain('must be unique');
  });

  it('has no byte-order mark', () => {
    expect(sql.charCodeAt(0)).not.toBe(0xfeff);
  });
});
