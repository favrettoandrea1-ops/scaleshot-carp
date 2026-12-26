/**
 * Lightweight inline SVG Weight Growth Chart for individual carp recapture history.
 */

export function renderGrowthChartSvg(captures) {
  const sorted = [...(captures || [])]
    .filter((c) => Number(c.weightKg) > 0)
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  if (sorted.length === 0) {
    return `<p class="muted small">Nessun dato di peso registrato.</p>`;
  }

  const weights = sorted.map((c) => Number(c.weightKg));
  const minW = Math.max(0, Math.floor(Math.min(...weights) - 1.5));
  const maxW = Math.ceil(Math.max(...weights) + 1.5);
  const span = Math.max(2, maxW - minW);

  const W = 520;
  const H = 166;
  const axisX = 42;
  const padL = 78;
  const padR = 52;
  const padT = 24;
  const padB = 30;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const pts = sorted.map((c, idx) => {
    const x = sorted.length === 1 ? padL + innerW / 2 : padL + (idx / (sorted.length - 1)) * innerW;
    const y = padT + innerH - ((Number(c.weightKg) - minW) / span) * innerH;
    return { x, y, weight: Number(c.weightKg), estimated: Boolean(c.weightEstimated), date: c.date };
  });

  const polyline = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const delta = sorted.length > 1 ? weights[weights.length - 1] - weights[0] : 0;
  const deltaStr =
    sorted.length > 1
      ? `${delta >= 0 ? '+' : ''}${delta.toFixed(1)} kg dal primo rilevamento`
      : pts[0]?.estimated
        ? 'Prima cattura (peso stimato)'
        : 'Prima cattura registrata — aggiungi una ricattura per vedere la crescita';

  const gridLines = [0, 0.5, 1]
    .map((f) => {
      const y = padT + innerH * (1 - f);
      const val = (minW + span * f).toFixed(1);
      return `
        <line x1="${axisX + 10}" y1="${y.toFixed(1)}" x2="${W - 16}" y2="${y.toFixed(1)}" stroke="rgba(239,236,228,0.12)" stroke-dasharray="4 4"/>
        <text x="${axisX}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#98a69b" font-family="JetBrains Mono, monospace" font-size="11">${val}</text>
      `;
    })
    .join('');

  const nodes = pts
    .map(
      (p) => `
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5" fill="${p.estimated ? '#dfa446' : '#98c67c'}" stroke="#101512" stroke-width="2"/>
      <text x="${p.x.toFixed(1)}" y="${(p.y - 10).toFixed(1)}" text-anchor="middle" fill="#efece4" font-family="JetBrains Mono, monospace" font-size="11" font-weight="700">${p.estimated ? '~' : ''}${p.weight.toFixed(1)} kg</text>
      <text x="${p.x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#98a69b" font-family="JetBrains Mono, monospace" font-size="10">${(p.date || '').slice(0, 10)}</text>
    `
    )
    .join('');

  return `
    <div class="growth-box">
      <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
        <h4 style="margin:0;">Curva di Crescita Peso</h4>
        <span class="mono small" style="color:var(--accent-strong);">${deltaStr}</span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="Grafico crescita peso carpa">
        ${gridLines}
        ${pts.length > 1 ? `<polyline points="${polyline}" fill="none" stroke="#82ad68" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
        ${nodes}
      </svg>
    </div>
  `;
}
