-- Backfill image_url for existing YouTube links that have no thumbnail.
-- Derives mqdefault.jpg thumbnail from the video ID in the URL.
UPDATE links
SET image_url = 'https://i.ytimg.com/vi/' ||
  CASE
    WHEN url LIKE '%youtube.com/watch?v=%'
      THEN split_part(split_part(url, 'v=', 2), '&', 1)
    WHEN url LIKE '%youtu.be/%'
      THEN split_part(split_part(url, 'youtu.be/', 2), '?', 1)
    ELSE NULL
  END || '/mqdefault.jpg'
WHERE image_url IS NULL
  AND (url LIKE '%youtube.com/watch?v=%' OR url LIKE '%youtu.be/%')
  AND length(
    CASE
      WHEN url LIKE '%youtube.com/watch?v=%'
        THEN split_part(split_part(url, 'v=', 2), '&', 1)
      WHEN url LIKE '%youtu.be/%'
        THEN split_part(split_part(url, 'youtu.be/', 2), '?', 1)
      ELSE ''
    END
  ) >= 8;
