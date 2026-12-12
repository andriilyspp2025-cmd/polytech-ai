export function initLanding() {
  const canvas = document.querySelector<HTMLCanvasElement>('#gravity')!;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  const noMotion = () => reduced.matches || root.dataset.motion === 'reduced' || root.dataset.simplify === 'on';
  const dots: {x:number; y:number; dx:number; dy:number; vx:number; vy:number; alpha:number}[] = [];
  let x = -1000, y = -1000, frame = 0;
  let color = '';

  function paint() {
    frame = 0;
    let moving = false;
    ctx!.clearRect(0, 0, canvas.width, canvas.height);
    ctx!.fillStyle = color;
    for (const d of dots) {
      const ax = x - d.x, ay = y - d.y;
      const falloff = Math.max(0, 1 - (ax * ax + ay * ay) / 18000);
      const pull = falloff * falloff * .64;
      d.vx = (d.vx + ax * pull * .1 - d.dx * .1) * .76;
      d.vy = (d.vy + ay * pull * .1 - d.dy * .1) * .76;
      d.dx += d.vx;
      d.dy += d.vy;
      if (Math.abs(d.vx) + Math.abs(d.vy) > .015) moving = true;
      ctx!.globalAlpha = d.alpha * (1 + falloff);
      ctx!.beginPath();
      ctx!.arc(d.x + d.dx, d.y + d.dy, 1 + falloff * .55, 0, Math.PI * 2);
      ctx!.fill();
    }
    if (moving) frame = requestAnimationFrame(paint);
  }
  function reset() {
    const { width, height } = canvas.getBoundingClientRect();
    const scale = Math.min(2, devicePixelRatio);
    canvas.width = width * scale;
    canvas.height = height * scale;
    ctx!.scale(scale, scale);
    color = getComputedStyle(canvas).color;
    dots.length = 0;
    const step = Math.max(20, Math.ceil(width / 86));
    for (let i = -Math.floor(width / step / 2); i <= width / step / 2; i++) {
      for (let j = -Math.floor(height / step / 2); j <= height / step / 2; j++) {
        const rx = i * step / width, ry = j * step / height;
        const radius = Math.hypot(rx, ry);
        const alpha = .38 * Math.max(0, 1 - radius * 1.95) ** 1.35;
        if (alpha < .01) continue;
        dots.push({ x: width / 2 + i * step, y: height / 2 + j * step, alpha, dx:0, dy:0, vx:0, vy:0 });
      }
    }
    x = y = -1000;
    cancelAnimationFrame(frame);
    paint();
  }
  new ResizeObserver(reset).observe(canvas);
  new MutationObserver(reset).observe(root, { attributes:true, attributeFilter:['data-site-theme','data-motion','data-palette','data-contrast'] });
  reduced.addEventListener('change', reset);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', reset);
  const stage = canvas.parentElement!;
  stage.addEventListener('pointermove', e => {
    if (noMotion() || e.pointerType === 'touch') return;
    const rect = canvas.getBoundingClientRect();
    x = e.clientX - rect.left;
    y = e.clientY - rect.top;
    if (!frame) frame = requestAnimationFrame(paint);
  });
  stage.addEventListener('pointerleave', () => {
    x = y = -1000;
    if (!frame && !noMotion()) frame = requestAnimationFrame(paint);
  });

  // Sample the actual display face so the particles land on the glyphs.
  const label = document.querySelector<HTMLElement>('#pixel-type')!;
  const pixels = label.querySelector('canvas')!;
  const brush = pixels.getContext('2d');
  if (!brush || noMotion()) return;
  const style = getComputedStyle(label);
  const font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
  const ink = style.color;
  label.style.color = 'transparent';
  void document.fonts.load(font, 'AI').then(() => {
    if (noMotion() || root.dataset.font === 'dyslexia') {
      label.style.color = '';
      return;
    }
    const w = pixels.width = label.offsetWidth;
    const h = pixels.height = label.offsetHeight;
    brush.font = font;
    brush.letterSpacing = style.letterSpacing;
    const metrics = brush.measureText('AI');
    brush.fillText('AI', 0, (h + metrics.actualBoundingBoxAscent) / 2);
    const raster = brush.getImageData(0, 0, w, h).data;
    const particles: { row: number; col: number; delay: number; drift: number }[] = [];
    const step = Math.max(2, Math.round(h / 32));
    for (let row = 0; row < h; row += step) {
      for (let col = 0; col < w; col += step) {
        if (raster[(row * w + col) * 4 + 3] > 100) {
          particles.push({row, col, delay: (1 - row / h) * .45 + Math.random() * .1, drift: (Math.random() - .5) * w});
        }
      }
    }
    const start = performance.now();
    const tick = (now: number) => {
      const progress = (now - start) / 900;
      brush.clearRect(0, 0, w, h);
      if (progress >= 1 || noMotion()) {
        label.style.color = '';
        return;
      }
      brush.fillStyle = ink;
      brush.globalAlpha = Math.min(1, (1 - progress) * 6);
      for (const { row, col, delay, drift } of particles) {
        const t = Math.min(1, Math.max(0, (progress - delay) / .44));
        if (t > 0) brush.fillRect(col + drift * (1-t)**2, row + h * (1-t)**2, step * .9, step * .9);
      }
      label.style.color = 'color-mix(in srgb,' + ink + ' ' + Math.max(0, (progress - .82) * 550) + '%, transparent)';
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }).catch(() => { label.style.color = ''; });
}
