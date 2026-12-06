-- Delete every record of one tenant (PRD §9: all test records are deleted when
-- testing ends). The tenant row itself stays, so the office can go on.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v tenant=ganesh-naik-uat -v delete_usage=false \
--        -f db/maintenance/delete_tenant_data.sql
--
-- It first prints the storage keys of the page images. Delete those from
-- object storage as well (everything under "<tenant id>/"), or the letters
-- themselves survive.
-- delete_usage=false keeps the page and token counts (no citizen data) for the
-- cost record; delete_usage=true removes them too.
BEGIN;

SELECT id AS tenant_id FROM citizen_connect.tenants WHERE slug = :'tenant' \gset
\if :{?tenant_id}
\else
  \echo 'No tenant with that slug.'
  ROLLBACK;
  \quit
\endif

\echo 'Page images to delete from object storage:'
SELECT storage_key FROM citizen_connect.application_pages WHERE tenant_id = :'tenant_id' ORDER BY storage_key;

-- Applications, and with them pages, audit trail, messages, readings, scores,
-- marks and shuffle plans.
DELETE FROM citizen_connect.applications WHERE tenant_id = :'tenant_id';
-- Briefings, with their marks.
DELETE FROM citizen_connect.briefings WHERE tenant_id = :'tenant_id';
-- Markers of earlier permanent deletes (token and staff name).
DELETE FROM citizen_connect.removed_applications WHERE tenant_id = :'tenant_id';
-- The staff AI allowance (keyed by staff mobile number).
DELETE FROM citizen_connect.ai_read_allowance WHERE tenant_id = :'tenant_id';

\if :delete_usage
  DELETE FROM citizen_connect.ai_usage WHERE tenant_id = :'tenant_id';
\endif

COMMIT;
