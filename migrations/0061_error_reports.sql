-- Error reports stay here now, so keep the report itself, not only its fingerprint.
ALTER TABLE error_issue_fingerprints ADD COLUMN report_json TEXT;
