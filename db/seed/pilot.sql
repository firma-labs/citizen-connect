-- The first office on the platform, for the pilot.
-- Its venues, departments (with response days) and categories are the draft
-- lists of PRD §10, copied from src/lib/reference.ts and messages/*.json on
-- 6 December 2026. Safe to run again: existing rows are left as they are.
--
-- No person or office is named in this file. Who the office belongs to is
-- data, given when the seed is run:
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 \
--     -v slug=<short-name> -v name='<name of the office>' -v office_holder='<name>' \
--     -f db/seed/pilot.sql
--
-- Run with no values (local development, the proof script) it creates a
-- placeholder office with the short name "pilot".
--
-- A further office (another minister, an MLA, an MP) is onboarded the same
-- way: one row in workspaces, then its own venues, departments and categories.

\if :{?slug}
\else
  \set slug pilot
\endif
\if :{?name}
\else
  \set name 'Pilot office'
\endif
\if :{?office_holder}
\else
  \set office_holder ''
\endif

INSERT INTO citizen_connect.workspaces (slug, name, office_type, level, state_code, office_holder)
VALUES (:'slug', :'name', 'minister', 'state', 'MH', NULLIF(:'office_holder', ''))
ON CONFLICT (slug) DO NOTHING;

INSERT INTO citizen_connect.venues (workspace_id, code, labels, sort_order)
SELECT t.id, v.*
FROM citizen_connect.workspaces t,
     (VALUES
       ('NM', '{"en": "Navi Mumbai", "mr": "नवी मुंबई", "hi": "नवी मुंबई"}'::jsonb, 1),
       ('TH', '{"en": "Thane", "mr": "ठाणे", "hi": "ठाणे"}'::jsonb, 2),
       ('PG', '{"en": "Palghar", "mr": "पालघर", "hi": "पालघर"}'::jsonb, 3)
     ) AS v (code, labels, sort_order)
WHERE t.slug = :'slug'
ON CONFLICT DO NOTHING;

INSERT INTO citizen_connect.departments (workspace_id, code, labels, sla_days, sort_order)
SELECT t.id, v.*
FROM citizen_connect.workspaces t,
     (VALUES
       ('NMMC', '{"en": "Navi Mumbai Municipal Corporation", "mr": "नवी मुंबई महानगरपालिका", "hi": "नवी मुंबई महानगर पालिका"}'::jsonb, 15, 1),
       ('TMC', '{"en": "Thane Municipal Corporation", "mr": "ठाणे महानगरपालिका", "hi": "ठाणे महानगर पालिका"}'::jsonb, 15, 2),
       ('CIDCO', '{"en": "CIDCO", "mr": "सिडको", "hi": "सिडको"}'::jsonb, 30, 3),
       ('REV', '{"en": "Revenue – Tahsildar / Collector", "mr": "महसूल – तहसीलदार / जिल्हाधिकारी", "hi": "राजस्व – तहसीलदार / कलेक्टर"}'::jsonb, 21, 4),
       ('POL', '{"en": "Police", "mr": "पोलीस", "hi": "पुलिस"}'::jsonb, 7, 5),
       ('FOR', '{"en": "Forest Department", "mr": "वन विभाग", "hi": "वन विभाग"}'::jsonb, 30, 6),
       ('TRB', '{"en": "Tribal Development", "mr": "आदिवासी विकास", "hi": "आदिवासी विकास"}'::jsonb, 30, 7),
       ('ZP', '{"en": "Zilla Parishad, Palghar", "mr": "जिल्हा परिषद, पालघर", "hi": "ज़िला परिषद, पालघर"}'::jsonb, 21, 8),
       ('MSEDCL', '{"en": "MSEDCL – Electricity", "mr": "महावितरण", "hi": "महावितरण – बिजली"}'::jsonb, 15, 9),
       ('FCS', '{"en": "Food & Civil Supplies", "mr": "अन्न व नागरी पुरवठा", "hi": "खाद्य एवं नागरिक आपूर्ति"}'::jsonb, 15, 10),
       ('PWD', '{"en": "Public Works Department", "mr": "सार्वजनिक बांधकाम विभाग", "hi": "लोक निर्माण विभाग"}'::jsonb, 30, 11),
       ('HLT', '{"en": "Public Health", "mr": "सार्वजनिक आरोग्य", "hi": "सार्वजनिक स्वास्थ्य"}'::jsonb, 7, 12),
       ('OTH', '{"en": "Minister''s office – other", "mr": "मंत्री कार्यालय – इतर", "hi": "मंत्री कार्यालय – अन्य"}'::jsonb, 15, 13)
     ) AS v (code, labels, sla_days, sort_order)
WHERE t.slug = :'slug'
ON CONFLICT DO NOTHING;

INSERT INTO citizen_connect.categories (workspace_id, code, labels, sort_order)
SELECT t.id, v.*
FROM citizen_connect.workspaces t,
     (VALUES
       ('water_supply', '{"en": "Water supply", "mr": "पाणीपुरवठा", "hi": "जल आपूर्ति"}'::jsonb, 1),
       ('roads_drainage', '{"en": "Roads & drainage", "mr": "रस्ते व गटारे", "hi": "सड़क और नाली"}'::jsonb, 2),
       ('housing_property', '{"en": "Housing / property", "mr": "घरकुल / मालमत्ता", "hi": "आवास / संपत्ति"}'::jsonb, 3),
       ('land_records', '{"en": "Land records", "mr": "जमीन अभिलेख", "hi": "भूमि अभिलेख"}'::jsonb, 4),
       ('pension_welfare', '{"en": "Pension & welfare", "mr": "निवृत्तीवेतन व कल्याण", "hi": "पेंशन और कल्याण"}'::jsonb, 5),
       ('ration_card', '{"en": "Ration card", "mr": "शिधापत्रिका", "hi": "राशन कार्ड"}'::jsonb, 6),
       ('electricity', '{"en": "Electricity", "mr": "वीज", "hi": "बिजली"}'::jsonb, 7),
       ('police_complaint', '{"en": "Police complaint", "mr": "पोलीस तक्रार", "hi": "पुलिस शिकायत"}'::jsonb, 8),
       ('wildlife_damage', '{"en": "Wildlife damage compensation", "mr": "वन्यजीव नुकसान भरपाई", "hi": "वन्यजीव क्षति मुआवज़ा"}'::jsonb, 9),
       ('forest_rights', '{"en": "Forest land / forest rights", "mr": "वनजमीन / वनहक्क", "hi": "वन भूमि / वन अधिकार"}'::jsonb, 10),
       ('health', '{"en": "Health", "mr": "आरोग्य", "hi": "स्वास्थ्य"}'::jsonb, 11),
       ('education', '{"en": "Education", "mr": "शिक्षण", "hi": "शिक्षा"}'::jsonb, 12),
       ('employment', '{"en": "Employment", "mr": "रोजगार", "hi": "रोज़गार"}'::jsonb, 13),
       ('other', '{"en": "Other", "mr": "इतर", "hi": "अन्य"}'::jsonb, 14)
     ) AS v (code, labels, sort_order)
WHERE t.slug = :'slug'
ON CONFLICT DO NOTHING;
