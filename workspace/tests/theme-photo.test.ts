import { afterEach, expect, test, vi } from 'vitest';
import { prepareThemePhoto } from '../src/renderer/shell/theme-photo';

afterEach(() => { vi.unstubAllGlobals(); });

test('unsupported, empty and oversized photos never reach the decoder', async () => {
  const decode = vi.fn();
  vi.stubGlobal('createImageBitmap', decode);
  for (const file of [
    new File(['<svg/>'], 'not-a-photo.svg', { type: 'image/svg+xml' }),
    new File([], 'empty.png', { type: 'image/png' }),
    { type: 'image/jpeg', size: 80_000_000 } as File,
  ]) await expect(prepareThemePhoto(file)).rejects.toThrow();
  expect(decode).not.toHaveBeenCalled();
});

test('the persisted picture is resized, re-encoded without metadata and tinted from visible pixels', async () => {
  const source = new File(['private camera data'], 'private location.png', { type: 'image/png' });
  const bitmap = { width: 6000, height: 4000, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', async () => bitmap);
  const pixels = new Uint8ClampedArray([250, 250, 250, 255, 255, 120, 60, 255, 0, 100, 255, 0]);
  const ctx = { drawImage() {}, getImageData: () => ({ data: pixels }) };
  let width = 0, height = 0;
  vi.stubGlobal('document', { createElement: () => ({
    width: 0, height: 0, getContext: () => ctx,
    toDataURL(type: string) {
      width = this.width;
      height = this.height;
      return 'data:' + type + ';base64,/9j/AA==';
    },
  }) });
  const photo = await prepareThemePhoto(source);
  expect(photo).toEqual({ src: 'data:image/jpeg;base64,/9j/AA==', color: '#ff783c' });
  expect(width).toBeGreaterThan(1000);
  expect(width).toBeLessThanOrEqual(2560);
  expect(width / height).toBeCloseTo(1.5, 2);
  expect(bitmap.close).toHaveBeenCalledOnce();
  bitmap.width = 100_000;
  await expect(prepareThemePhoto(source)).rejects.toThrow();
  expect(bitmap.close).toHaveBeenCalledTimes(2);
});

test('busy photos get a smaller local preview when changing JPEG quality alone cannot fit the budget', async () => {
  const bitmap = { width: 4096, height: 4096, close() {} };
  vi.stubGlobal('createImageBitmap', async () => bitmap);
  const pixels = new Uint8ClampedArray([26, 26, 26, 255]);
  const ctx = { drawImage() {}, getImageData: () => ({ data: pixels }) };
  vi.stubGlobal('document', { createElement: () => ({
    width: 0, height: 0, getContext: () => ctx,
    toDataURL() {
      return 'data:image/jpeg;base64,/9j/' + (this.width > 1600 ? 'A'.repeat(2_000_000) : 'AA==');
    },
  }) });
  const photo = await prepareThemePhoto(new File(['camera'], 'photo.jpg', { type: 'image/jpeg' }));
  expect(photo.src).toBe('data:image/jpeg;base64,/9j/AA==');
  expect(photo.color).toMatch(/^#[0-9a-f]{6}$/);
});
