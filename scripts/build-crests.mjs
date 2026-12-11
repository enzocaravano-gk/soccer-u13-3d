#!/usr/bin/env node
/*
 * Copyright (c) 2026 Christopher Guindon and others
 *
 * This program and the accompanying materials are made available
 * under the terms of the Eclipse Public License 2.0,
 * which is available at https://www.eclipse.org/legal/epl-2.0/.
 *
 * SPDX-License-Identifier: EPL-2.0
 */

/**
 * Generates a simple crest for every club in src/sim/clubs.ts: the home shirt's pattern in the club
 * colours, with the club code in a roundel. 4:3, like the flags they replace, so the same CSS fits.
 * The output (public/assets/crests/*.svg) is committed; re-run after changing a club's colours:
 *   node scripts/build-crests.mjs        (Node 23.6+, which runs TypeScript files directly)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLUB_SPECS } from '../src/sim/clubs.ts';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'assets', 'crests');
mkdirSync(out, { recursive: true });

/** Relative luminance (0 dark … 1 light) of a #rrggbb colour, to pick readable text. */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The shirt pattern drawn over the primary background, in the secondary colour. */
function pattern(name, c) {
  switch (name) {
    case 'stripes':
      return [15, 45, 75, 105].map((x) => `<rect x="${x - 7.5}" y="0" width="15" height="90" fill="${c}"/>`).join('');
    case 'hoops':
      return [0, 30, 60].map((y) => `<rect x="0" y="${y + 7.5}" width="120" height="15" fill="${c}"/>`).join('');
    case 'halves':
      return `<rect x="60" y="0" width="60" height="90" fill="${c}"/>`;
    case 'sash':
      return `<polygon points="0,10 0,40 110,90 120,90 120,60 20,0 0,0" fill="${c}"/>`;
    case 'sleeves':
      return `<rect x="0" y="0" width="22" height="90" fill="${c}"/><rect x="98" y="0" width="22" height="90" fill="${c}"/>`;
    case 'checks': {
      let s = '';
      for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) if ((x + y) % 2) s += `<rect x="${x * 30}" y="${y * 30}" width="30" height="30" fill="${c}"/>`;
      return s;
    }
    default:
      return `<rect x="0" y="74" width="120" height="16" fill="${c}"/>`;
  }
}

for (const club of CLUB_SPECS) {
  const [shirt, secondary, , , pat, trim] = club.home;
  // A light shirt gets a dark roundel: the club's own dark colour when it has one, else near-black.
  const disc = luminance(shirt) > 0.6 ? (luminance(secondary) < 0.3 ? secondary : '#111827') : '#ffffff';
  const ink = disc === '#ffffff' ? (luminance(shirt) > 0.6 ? '#111827' : shirt) : '#ffffff';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90" width="120" height="90">
<rect width="120" height="90" fill="${shirt}"/>${pattern(pat, secondary)}
<circle cx="60" cy="45" r="27" fill="${disc}" stroke="${trim}" stroke-width="4"/>
<text x="60" y="53.5" text-anchor="middle" font-family="Inter, Arial, Helvetica, sans-serif" font-weight="800" font-size="23" fill="${ink}">${club.code}</text>
</svg>
`;
  writeFileSync(join(out, `${club.code.toLowerCase()}.svg`), svg);
}
console.log(`${CLUB_SPECS.length} crests written to ${out}`);
