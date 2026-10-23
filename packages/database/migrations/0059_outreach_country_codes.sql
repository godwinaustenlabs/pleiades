-- Data repair: "UK" is not an ISO 3166-1 code; Great Britain is GB, which is what
-- Google Places returns and what allowed_countries is compared against. Leads stamped
-- "UK" from a target's locations were silently excluded from every send (found
-- 2026-10-23). The code now normalises on the way in; this fixes what is already stored.
UPDATE contacts_leads SET country = 'GB' WHERE upper(country) = 'UK';
UPDATE contacts_leads SET country = 'GR' WHERE upper(country) = 'EL';
UPDATE outreach_targets SET locations = replace(locations, '"country":"UK"', '"country":"GB"') WHERE locations LIKE '%"country":"UK"%';
UPDATE outreach_config SET value = replace(value, '"UK"', '"GB"') WHERE config_key = 'allowed_countries' AND value LIKE '%"UK"%';
