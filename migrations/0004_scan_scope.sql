-- Scoped scans (decision 45): NULL scans every credential; otherwise a credential type page slug, such as
-- 'edge-certificates', and the run reads only that page's resources.
ALTER TABLE scan_runs ADD COLUMN scope TEXT;
