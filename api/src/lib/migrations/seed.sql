-- Idempotent PayLink defaults. This runs after migrations on startup.
-- It only inserts a default when no row exists for that key; it never
-- updates, reactivates, or overwrites an admin's existing values.

INSERT INTO billers (code, name, protocol, status, timeout_seconds)
SELECT seed.code, seed.name, seed.protocol, 'active', 10
FROM (VALUES
    ('ELECTROCO', 'ElectroCo', 'rest_json'),
    ('AQUACO', 'AquaCo', 'soap_xml'),
    ('TOPUPNET', 'TopUpNet', 'async_rest_json')
) AS seed (code, name, protocol)
WHERE NOT EXISTS (
    SELECT 1 FROM billers existing WHERE existing.code = seed.code
);

INSERT INTO services (biller_id, service_type, name, min_amount, max_amount, is_active)
SELECT b.id, seed.service_type, seed.name, seed.min_amount, seed.max_amount, TRUE
FROM billers b
JOIN (VALUES
    ('ELECTROCO', 'electricity', 'Electricity Bill', 5.00, 10000.00),
    ('AQUACO', 'water', 'Water Bill', 5.00, 10000.00),
    ('TOPUPNET', 'mobile_topup', 'Mobile Top-Up', 5.00, 10000.00)
) AS seed (biller_code, service_type, name, min_amount, max_amount)
    ON seed.biller_code = b.code
WHERE NOT EXISTS (
    SELECT 1
    FROM services existing
    WHERE existing.biller_id = b.id
      AND existing.service_type = seed.service_type
);

INSERT INTO input_fields (service_id, field_name, label, validation_regex, is_required)
SELECT s.id, seed.field_name, seed.label, seed.validation_regex, TRUE
FROM services s
JOIN billers b ON b.id = s.biller_id
JOIN (VALUES
    ('ELECTROCO', 'electricity', 'meter_number', 'Meter Number', '^[0-9]{5,20}$'),
    ('AQUACO', 'water', 'account_number', 'Account Number', '^[0-9]{5,20}$'),
    ('TOPUPNET', 'mobile_topup', 'phone_number', 'Phone Number', '^01[0-9]{9}$')
) AS seed (biller_code, service_type, field_name, label, validation_regex)
    ON seed.biller_code = b.code AND seed.service_type = s.service_type
WHERE NOT EXISTS (
    SELECT 1
    FROM input_fields existing
    WHERE existing.service_id = s.id
      AND existing.field_name = seed.field_name
);

INSERT INTO fee_rules (
    service_type, fee_model, fixed_amount,
    percentage_rate, min_fee, tier_threshold,
    lower_tier_fee, upper_tier_fee, commission_rate
)
SELECT
    seed.service_type, seed.fee_model, seed.fixed_amount,
    seed.percentage_rate, seed.min_fee, seed.tier_threshold,
    seed.lower_tier_fee, seed.upper_tier_fee, 0.4000
FROM (VALUES
    ('electricity', 'fixed', 2.50::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric),
    ('water', 'fixed', 2.50::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric),
    ('mobile_topup', 'percentage', NULL::numeric, 1.5000::numeric, 1.00::numeric, NULL::numeric, NULL::numeric, NULL::numeric),
    ('internet', 'tiered', NULL::numeric, NULL::numeric, NULL::numeric, 200.00::numeric, 2.00::numeric, 4.00::numeric)
) AS seed (
    service_type, fee_model, fixed_amount,
    percentage_rate, min_fee, tier_threshold,
    lower_tier_fee, upper_tier_fee
)
WHERE NOT EXISTS (
    SELECT 1
    FROM fee_rules existing
    WHERE existing.service_type = seed.service_type
      AND existing.biller_code IS NULL
);
