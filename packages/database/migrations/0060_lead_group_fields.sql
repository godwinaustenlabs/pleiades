-- Imported spreadsheets: a group's own columns.
--
-- A file imported into a lead group maps its columns onto the built-in lead fields
-- where it can (email, phone, company…) and keeps every other column as a field of
-- that GROUP. The definitions live on the group, the values on the lead, both JSON:
--
--   lead_groups.fields          [{"key":"clinic_type","label":"Clinic type","type":"text"}, …]
--   contacts_leads.custom_fields {"clinic_type":"Dental", …}
--
-- JSON rather than a table per group, or ALTER TABLE per column: a spreadsheet's
-- columns are the operator's, not the schema's, and adding a column to
-- contacts_leads for every header anyone ever imports is not a migration a person
-- reviews. Additive only.
ALTER TABLE lead_groups ADD COLUMN fields TEXT;
ALTER TABLE contacts_leads ADD COLUMN custom_fields TEXT;
