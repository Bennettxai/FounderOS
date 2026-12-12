'use client';
import * as React from 'react';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
import { encode } from 'uqr';
import { cn } from '@/lib/utils';

export type QRCodeProps = Omit<React.ComponentProps<'svg'>, 'children'> & {
  /** What to encode, e.g. an otpauth:// URI. It is encoded here, on the device, and never sent anywhere. */
  value: string;
  /** Accessible name, e.g. "Scan with your authenticator app". */
  label: string;
  /** Rendered size in px (the SVG scales cleanly). */
  size?: number;
  /** Error correction: L, M (default), Q or H. */
  ecc?: 'L' | 'M' | 'Q' | 'H';
  /** Modules of quiet zone round the code (the spec asks for 4). */
  quiet?: number;
  /** Tokens for the modules and the ground. Defaults stay dark on light on every ground. */
  ink?: string;
  ground?: string;
};

/** One path for all dark modules, a 1 × 1 square per module, merged along each row. */
export function qrPath(data: boolean[][], offset: number): string {
  let d = '';
  data.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < row.length && row[x + run]) run++;
      d += `M${x + offset} ${y + offset}h${run}v1h-${run}z`;
      x += run;
    }
  });
  return d;
}

/**
 * QRCode (L-W01-1): a value in, an SVG out. Encoded on the device with no network call, so a 2FA secret in an
 * otpauth:// URI never leaves the page. Dark modules on a light ground on every ground (--g-qr-ink, --g-qr-ground),
 * with a 4-module quiet zone, so any camera reads it.
 */
function QRCode({ value, label, size = 192, ecc = 'M', quiet = 4, ink = 'var(--g-qr-ink)', ground = 'var(--g-qr-ground)', className, ...props }: QRCodeProps) {
  const qr = React.useMemo(() => encode(value, { ecc, border: 0 }), [value, ecc]);
  const n = qr.size + quiet * 2;
  return (
    <svg
      data-slot="qr-code"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${n} ${n}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      className={cn('block rounded-[10px] shadow-[var(--g-shadow-sm)]', className)}
      {...props}
    >
      <rect width={n} height={n} fill={ground} />
      <path d={qrPath(qr.data, quiet)} fill={ink} />
    </svg>
  );
}

export { QRCode };
