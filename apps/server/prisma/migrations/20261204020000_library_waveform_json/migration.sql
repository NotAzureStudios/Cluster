-- Library waveforms are now peaks JSON (what the audio viewer reads), not a PNG.
-- Drop the old PNG rows; they rebuild on next view.
DELETE FROM "LibraryDerivative" WHERE "kind" = 'waveform' AND COALESCE("mimeType", '') <> 'application/vnd.cluster.waveform+json';
