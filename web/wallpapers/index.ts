import pandemonium from './pandemonium.webp';
import triumph from './roman-triumph.webp';

// Store the ID across builds. Vite fingerprints the files separately for the site and desktop.
export const wallpapers = [
  { id: 'pandemonium', name: 'Pandemonium', src: pandemonium, color: '#a13a1a' },
  { id: 'roman-triumph', name: 'Roman Triumph', src: triumph, color: '#9ac8dd' },
];
