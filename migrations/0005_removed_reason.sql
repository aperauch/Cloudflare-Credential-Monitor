-- Why a credential was removed (decision 55). NULL: a successful scan of its scope no longer found it in Cloudflare.
-- 'source_removed': its source was taken out of SCAN_SOURCES, so nothing scans it anymore.
ALTER TABLE credentials ADD COLUMN removed_reason TEXT;
