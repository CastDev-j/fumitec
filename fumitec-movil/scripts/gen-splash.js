const sharp = require('sharp');
const path = require('path');

const MIP = path.resolve(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
const sizes = {
  mdpi: 96,
  hdpi: 144,
  xhdpi: 192,
  xxhdpi: 288,
  xxxhdpi: 384,
};

const drop = `<defs>
  <linearGradient id="dropGrad" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#6ee7b7"/>
    <stop offset="0.55" stop-color="#34d399"/>
    <stop offset="1" stop-color="#059669"/>
  </linearGradient>
</defs>
<path d="M100 34 C 62 82 44 110 44 140 A 56 56 0 1 0 156 140 C 156 110 138 82 100 34 Z" fill="url(#dropGrad)"/>
<ellipse cx="80" cy="120" rx="14" ry="20" fill="rgba(255,255,255,0.32)"/>
<ellipse cx="86" cy="112" rx="6" ry="10" fill="rgba(255,255,255,0.55)"/>`;

function svgLogo(size) {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
       <rect width="${size}" height="${size}" fill="#0a0a0a"/>
       <g transform="translate(${size / 2} ${size / 2}) scale(${size / 250}) translate(-100 -100)">${drop}</g>
     </svg>`
  );
}

(async () => {
  for (const [d, size] of Object.entries(sizes)) {
    await sharp(svgLogo(size)).rotate().png().toFile(path.join(MIP, `drawable-${d}`, 'splashscreen_logo.png'));
    console.log('splash', d, 'OK', `${size}x${size}`);
  }
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});