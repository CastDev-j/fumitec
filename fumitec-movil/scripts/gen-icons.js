const sharp = require('sharp');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ASSETS = path.join(ROOT, 'assets');
const MIP = path.join(ROOT, 'android', 'app', 'src', 'main', 'res');

/* Gota verde (viewport 200x200), mismo diseno que SprayLogo de la app */
const dropMark = (monochrome) => {
  const S = monochrome ? '#ffffff' : null;
  const fill = S ? '#ffffff' : `url(#dropGrad)`;
  const shine1 = S ? `none` : `rgba(255,255,255,0.32)`;
  const shine2 = S ? `none` : `rgba(255,255,255,0.55)`;
  return (
    `<defs>` +
    (S
      ? ``
      : `<linearGradient id="dropGrad" x1="0" y1="0" x2="0" y2="1">
           <stop offset="0" stop-color="#6ee7b7"/>
           <stop offset="0.55" stop-color="#34d399"/>
           <stop offset="1" stop-color="#059669"/>
         </linearGradient>`) +
    `</defs>
     <path d="M100 34 C 62 82 44 110 44 140 A 56 56 0 1 0 156 140 C 156 110 138 82 100 34 Z" fill="${fill}"/>
     <ellipse cx="80" cy="120" rx="14" ry="20" fill="${shine1}"/>
     <ellipse cx="86" cy="112" rx="6" ry="10" fill="${shine2}"/>`
  );
};

function svg(size, bg, draw, scaleMul) {
  const scale = (size / 200) * (scaleMul ?? 1);
  let extra = '';
  if (bg) extra = `<rect width="${size}" height="${size}" fill="${bg}"/>`;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
       ${extra}
       <g transform="translate(${size / 2} ${size / 2}) scale(${scale}) translate(-100 -100)">${draw}</g>
     </svg>`
  );
}

const DEN = { 48: 'mdpi', 72: 'hdpi', 96: 'xhdpi', 144: 'xxhdpi', 192: 'xxxhdpi' };
function den(size) {
  if (DEN[size]) return DEN[size];
  return size === 162 ? 'hdpi' : size === 216 ? 'xhdpi' : size === 324 ? 'xxhdpi' : size === 432 ? 'xxxhdpi' : 'mdpi';
}

async function main() {
  const fm = { format: 'webp', quality: 100 };
  const legacy = [48, 72, 96, 144, 192];
  const adaptive = [108, 162, 216, 324, 432];
  const FGS = 0.8;

  const logo = dropMark(false);
  const logoMono = dropMark(true);

  // Icono completo (fondo oscuro) para launcher legacy / round
  for (const size of legacy) {
    const buf = await sharp(svg(size, '#0a0a0a', logo)).rotate().toFormat('webp', fm).toBuffer();
    await sharp(buf).toFile(path.join(MIP, `mipmap-${den(size)}`, 'ic_launcher.webp'));
    await sharp(buf).toFile(path.join(MIP, `mipmap-${den(size)}`, 'ic_launcher_round.webp'));
  }

  // Adaptativo: fondo solido + logo en zona segura + monocromo
  for (const size of adaptive) {
    const bg = await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="#0a0a0a"/></svg>`
      )
    )
      .rotate()
      .toFormat('webp', fm)
      .toBuffer();
    await sharp(bg).toFile(path.join(MIP, `mipmap-${den(size)}`, 'ic_launcher_background.webp'));

    const fg = await sharp(svg(size, null, logo, FGS)).rotate().png().toBuffer();
    await sharp(fg).toFile(path.join(MIP, `mipmap-${den(size)}`, 'ic_launcher_foreground.webp'));

    const mono = await sharp(svg(size, null, logoMono, FGS)).rotate().png().toBuffer();
    await sharp(mono).toFile(path.join(MIP, `mipmap-${den(size)}`, 'ic_launcher_monochrome.webp'));
  }

  // assets/ del App (icono base + adaptativos + favicon/splash)
  await sharp(svg(1024, '#0a0a0a', logo)).rotate().png().toFile(path.join(ASSETS, 'icon.png'));
  await sharp(svg(1024, null, logo, FGS)).rotate().png().toFile(path.join(ASSETS, 'android-icon-foreground.png'));
  await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="#0a0a0a"/></svg>`
    )
  )
    .rotate()
    .png()
    .toFile(path.join(ASSETS, 'android-icon-background.png'));
  await sharp(svg(1024, null, logoMono, FGS)).rotate().png().toFile(path.join(ASSETS, 'android-icon-monochrome.png'));
  await sharp(svg(64, '#0a0a0a', logo)).rotate().png().toFile(path.join(ASSETS, 'favicon.png'));
  await sharp(svg(1024, '#0a0a0a', logo)).rotate().png().toFile(path.join(ASSETS, 'splash-icon.png'));

  console.log('OK: iconos generados');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});