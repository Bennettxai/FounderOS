export const MAX_PASTED_MEDIA_BYTES = 32 * 1024 * 1024;

// Finder may omit the MIME type for camera and video formats Chromium cannot play.
const extensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.avif', '.tif', '.tiff', '.dng',
  '.mov', '.mp4', '.m4v', '.webm', '.mkv', '.avi', '.mpg', '.mpeg'];
export const MEDIA_ACCEPT = ['image/*', 'video/*', ...extensions].join(',');

export function isMedia({ name, type }: File) {
  return /^(image|video)\//.test(type) || extensions.includes(name.slice(name.lastIndexOf('.')).toLowerCase());
}
