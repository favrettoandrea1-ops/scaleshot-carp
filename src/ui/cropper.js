/**
 * Interactive Touch & Mouse Flank ROI Cropper
 * Lets the angler drag/resize the biometric flank box directly on top of the FULL trophy photo
 * (Angler + Carp) without modifying or cropping the saved keepsake image.
 */

export class FlankCropper {
  constructor(canvas, onChange) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = onChange;
    this.img = null;
    this.roi = { x: 0.22, y: 0.28, w: 0.56, h: 0.44 };
    this.dragMode = null; // 'move' | 'tl' | 'tr' | 'bl' | 'br'
    this.startPt = null;
    this.startRoi = null;
    this._bindEvents();
  }

  setImage(img, initialRoi) {
    this.img = img;
    this.roi = initialRoi
      ? { ...initialRoi }
      : { x: 0.2, y: 0.34, w: 0.6, h: 0.42 }; // defaults nicely over carp held in front of angler!
    const maxW = 720;
    const scale = Math.min(1, maxW / (img.naturalWidth || img.width));
    this.canvas.width = Math.round((img.naturalWidth || img.width) * scale);
    this.canvas.height = Math.round((img.naturalHeight || img.height) * scale);
    this.render();
  }

  getRoi() {
    return { ...this.roi };
  }

  _getCanvasPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      nx: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      ny: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  }

  _hitTest(pt) {
    const { x, y, w, h } = this.roi;
    const tol = 0.065;
    if (Math.hypot(pt.nx - x, pt.ny - y) < tol) return 'tl';
    if (Math.hypot(pt.nx - (x + w), pt.ny - y) < tol) return 'tr';
    if (Math.hypot(pt.nx - x, pt.ny - (y + h)) < tol) return 'bl';
    if (Math.hypot(pt.nx - (x + w), pt.ny - (y + h)) < tol) return 'br';
    if (pt.nx >= x && pt.nx <= x + w && pt.ny >= y && pt.ny <= y + h) return 'move';
    return 'new';
  }

  _bindEvents() {
    const onDown = (e) => {
      if (!this.img) return;
      e.preventDefault();
      const pt = this._getCanvasPoint(e);
      this.dragMode = this._hitTest(pt);
      this.startPt = pt;
      this.startRoi = { ...this.roi };
    };

    const onMove = (e) => {
      if (!this.dragMode || !this.img) return;
      e.preventDefault();
      const pt = this._getCanvasPoint(e);
      const dx = pt.nx - this.startPt.nx;
      const dy = pt.ny - this.startPt.ny;
      const s = this.startRoi;
      const minW = 0.16;
      const minH = 0.12;

      if (this.dragMode === 'move') {
        this.roi.x = Math.max(0, Math.min(1 - s.w, s.x + dx));
        this.roi.y = Math.max(0, Math.min(1 - s.h, s.y + dy));
      } else if (this.dragMode === 'tl') {
        const nx = Math.max(0, Math.min(s.x + s.w - minW, s.x + dx));
        const ny = Math.max(0, Math.min(s.y + s.h - minH, s.y + dy));
        this.roi = { x: nx, y: ny, w: s.x + s.w - nx, h: s.y + s.h - ny };
      } else if (this.dragMode === 'tr') {
        const right = Math.min(1, Math.max(s.x + minW, s.x + s.w + dx));
        const ny = Math.max(0, Math.min(s.y + s.h - minH, s.y + dy));
        this.roi = { x: s.x, y: ny, w: right - s.x, h: s.y + s.h - ny };
      } else if (this.dragMode === 'bl') {
        const nx = Math.max(0, Math.min(s.x + s.w - minW, s.x + dx));
        const bottom = Math.min(1, Math.max(s.y + minH, s.y + s.h + dy));
        this.roi = { x: nx, y: s.y, w: s.x + s.w - nx, h: bottom - s.y };
      } else if (this.dragMode === 'br') {
        const right = Math.min(1, Math.max(s.x + minW, s.x + s.w + dx));
        const bottom = Math.min(1, Math.max(s.y + minH, s.y + s.h + dy));
        this.roi = { x: s.x, y: s.y, w: right - s.x, h: bottom - s.y };
      } else if (this.dragMode === 'new') {
        const x0 = Math.min(this.startPt.nx, pt.nx);
        const y0 = Math.min(this.startPt.ny, pt.ny);
        const w = Math.max(minW, Math.abs(pt.nx - this.startPt.nx));
        const h = Math.max(minH, Math.abs(pt.ny - this.startPt.ny));
        this.roi = {
          x: Math.max(0, Math.min(1 - w, x0)),
          y: Math.max(0, Math.min(1 - h, y0)),
          w: Math.min(1, w),
          h: Math.min(1, h),
        };
      }

      this.render();
      if (this.onChange) this.onChange(this.getRoi());
    };

    const onUp = () => {
      this.dragMode = null;
    };

    this.canvas.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);

    this.canvas.addEventListener('touchstart', onDown, { passive: false });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
  }

  render() {
    if (!this.img) return;
    const { width: W, height: H } = this.canvas;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.img, 0, 0, W, H);

    const rx = this.roi.x * W;
    const ry = this.roi.y * H;
    const rw = this.roi.w * W;
    const rh = this.roi.h * H;

    // Dim outside ROI
    ctx.fillStyle = 'rgba(10, 14, 11, 0.56)';
    ctx.fillRect(0, 0, W, ry);
    ctx.fillRect(0, ry + rh, W, H - (ry + rh));
    ctx.fillRect(0, ry, rx, rh);
    ctx.fillRect(rx + rw, ry, W - (rx + rw), rh);

    // Draw elliptical carp-body analysis mask preview inside ROI
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 194, 120, 0.45)';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(rx + rw / 2, ry + rh / 2, rw * 0.46, rh * 0.42, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // Crisp ROI box
    ctx.strokeStyle = '#94c278';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(rx, ry, rw, rh);

    // Label
    ctx.fillStyle = 'rgba(15, 20, 17, 0.85)';
    ctx.fillRect(rx, Math.max(0, ry - 22), 146, 20);
    ctx.fillStyle = '#98c67c';
    ctx.font = '700 11px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('AREA SQUAME SCALEID', rx + 6, Math.max(14, ry - 8));

    // Corner handles (large enough for wet thumbs)
    const corners = [
      [rx, ry],
      [rx + rw, ry],
      [rx, ry + rh],
      [rx + rw, ry + rh],
    ];
    ctx.fillStyle = '#efece4';
    ctx.strokeStyle = '#0f1411';
    ctx.lineWidth = 2;
    for (const [cx, cy] of corners) {
      ctx.beginPath();
      ctx.arc(cx, cy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}
