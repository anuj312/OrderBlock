/* Order X-Ray client. Plain JS + canvas, no framework. */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  // Canvas palette per theme (CSS uses the matching custom properties in xray.css)
  const THEMES = {
    dark: {
      bull: '#21e38b', bear: '#ff3d5e', amber: '#ffb020', yellow: '#ffd23f', blue: '#3d7bff',
      text: '#d6e4dd', muted: '#6b7f77', strong: '#ffffff', grid: 'rgba(160,255,210,0.07)',
      bullRgb: '33,227,139', bearRgb: '255,61,94', ink: '255,255,255', shade: '0,0,0',
      plot: 'rgba(2,6,6,0.55)', glow: 1, sweep: '120,255,200', dot: '#ffffff',
      candleUp: '#c9ffe4', candleUp2: '#7df0b8', candleDn: '#ff6b84', dim: 0.17, vp: 0.42,
    },
    light: {
      bull: '#0a9e58', bear: '#de2848', amber: '#c97a00', yellow: '#b88600', blue: '#2a62e6',
      text: '#1d2a25', muted: '#64746d', strong: '#0b1512', grid: 'rgba(20,60,45,0.09)',
      bullRgb: '10,158,88', bearRgb: '222,40,72', ink: '15,30,25', shade: '255,255,255',
      plot: '#ffffff', glow: 0.2, sweep: '10,158,88', dot: null,
      candleUp: '#0a9e58', candleUp2: '#0a9e58', candleDn: '#de2848', dim: 0.2, vp: 0.34,
    },
  };
  const theme = () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
  let C = THEMES[theme()];
  const A = (rgb, a) => `rgba(${rgb},${a})`;
  const sideRgb = x => (x.side === 'bull' ? C.bullRgb : C.bearRgb);
  const POLL_MS = 5000; // matches the server's PUBLISH_SECONDS default
  // Plan status shown on tiles, cards and the popup. A plan still OPEN within 5 minutes
  // (one candle) of being locked is shown as ZONE FORMED.
  const ZONE_NEW_SEC = 300;
  const ST_SHORT = { 'ZONE FORMED': 'ZONE', OPEN: 'OPEN', 'IN ZONE': 'IN', 'T1 HIT': 'T1', 'T2 HIT': 'T2', STOPPED: 'SL' };
  function planStatus(s) {
    if (!s) return null;
    const st = s.status || 'OPEN', now = S.board && S.board.status.now;
    return st === 'OPEN' && s.locked && s.lockedAt && now && now - s.lockedAt < ZONE_NEW_SEC ? 'ZONE FORMED' : st;
  }
  const RM = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SESSION_SEC = 22500; // 09:15 -> 15:30
  const S = { board: null, hist: null, histKey: null, by: {}, charts: {}, hlSector: null, pop: null, mobile: false };

  // ----------------------------------------------------------------- format
  const nf2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const px = v => (v == null ? '–' : nf2.format(v));
  const pct = (v, d = 2) => (v == null ? '–' : (v >= 0 ? '+' : '') + v.toFixed(d) + '%');
  const sgn = (v, d = 2) => (v == null ? '–' : (v >= 0 ? '+' : '') + nf2.format(v));
  const big = v => {
    if (v == null) return '–';
    const a = Math.abs(v), s = v >= 0 ? '+' : '-';
    if (a >= 1e7) return s + (a / 1e7).toFixed(2) + 'Cr';
    if (a >= 1e5) return s + (a / 1e5).toFixed(2) + 'L';
    if (a >= 1e3) return s + (a / 1e3).toFixed(1) + 'K';
    return s + a.toFixed(0);
  };
  const tfmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  const tfmtS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const hhmm = ts => tfmt.format(new Date(ts * 1000));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dots = cv => '●'.repeat(Math.max(1, Math.ceil(cv / 20)));
  const initials = s => s.replace(/[^A-Z0-9]/g, '').slice(0, 2);
  const hue = s => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; };
  const side = x => (x.side === 'bull' ? C.bull : C.bear);

  function fitCanvas(cv) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h, dpr };
  }

  // ----------------------------------------------------------------- data
  async function poll() {
    try {
      const r = await fetch('/api/board', { cache: 'no-store' });
      if (r.ok) {
        const b = await r.json();
        if (b && b.status) await onBoard(b);
      }
    } catch (e) { setPhase('OFFLINE', ''); }
    setTimeout(poll, POLL_MS);
  }

  async function loadHistory(force) {
    const b = S.board;
    const key = Math.floor(b.status.now / 300) + ':' + b.status.session;
    if (!force && key === S.histKey && S.hist) return;
    try {
      const r = await fetch('/api/history', { cache: 'no-store' });
      if (r.ok) { S.hist = await r.json(); S.histKey = key; }
    } catch (e) { /* keep previous */ }
  }

  async function onBoard(b) {
    S.board = b;
    S.by = Object.fromEntries(b.stocks.map(x => [x.s, x]));
    await loadHistory(false);
    renderHeader(b);
    renderTiles('bull'); renderTiles('bear');
    renderCards('bull'); renderCards('bear');
    xray.rebuild();
    renderSectors();
    pulse.draw();
    if (S.pop) refreshPop();
  }

  // ----------------------------------------------------------------- header
  function setPhase(text, cls) {
    const el = $('#phase'); el.textContent = text; el.className = 'phase ' + (cls || '');
  }
  function renderHeader(b) {
    const st = b.status;
    if (st.mode === 'demo') setPhase('DEMO · ' + st.phase, 'demo');
    else setPhase(st.phase === 'LIVE' ? 'LIVE' : st.phase === 'PRE' ? 'PRE-OPEN' : 'CLOSED · ' + st.session, st.phase === 'LIVE' ? 'live' : '');
    $('#clock').textContent = tfmtS.format(new Date(st.now * 1000)) + ' IST';
    $('#load').textContent = st.loaded < st.total ? `history ${st.loaded}/${st.total}` : (st.ticker && st.mode === 'kite' && st.ticker !== 'connected' ? 'ticker ' + st.ticker : '');
    $('#nBull').textContent = b.counts.bull; $('#nBear').textContent = b.counts.bear;
    $('#breadthUp').style.width = (b.counts.n ? b.counts.up / b.counts.n * 100 : 50) + '%';
    $('#q').placeholder = `Search ${b.counts.n} stocks`;
    const ban = $('#banner');
    if (st.error) { ban.hidden = false; ban.textContent = st.error; } else ban.hidden = true;
  }

  // ----------------------------------------------------------------- tiles
  // Ranks per tile column. Column c1 (ranks 1-3, largest tiles) sits next to the pick cards;
  // then 4-7, 8-12 and 13-20 going left, each column with more, smaller tiles.
  const COL_SIZES = [3, 4, 5, 8];
  const COL_FR = { c1: '1.3fr', c2: '1.05fr', c3: '.92fr', c4: '.82fr' };
  function columns(n) {
    const out = []; let start = 1;
    COL_SIZES.forEach((sz, i) => {
      const k = i === COL_SIZES.length - 1 ? n - start + 1 : Math.min(sz, n - start + 1);
      if (k > 0) out.push(['c' + (i + 1), Array.from({ length: k }, (_, j) => start + j)]);
      start += Math.max(0, k);
    });
    return out.reverse();
  }
  function buildTiles(el, n) {
    const cols = columns(n);
    el.style.gridTemplateColumns = cols.map(([c]) => COL_FR[c]).join(' ');
    el.innerHTML = cols.map(([c, ranks]) =>
      `<div class="tcol ${c}" style="grid-template-rows:repeat(${ranks.length},1fr)">` +
      ranks.map(k => `<div class="tile empty" data-rank="${k}"><canvas class="vp"></canvas>
        <div class="t-row">${c === 'c1' ? '<span class="t-logo"></span>' : ''}<span class="sym">–</span><span class="rk">${String(k).padStart(2, '0')}</span></div>
        <div class="t-line"><div class="t-chg"></div><span class="st t-st" hidden></span></div><div class="t-bu"></div><span class="dr"></span><div class="t-px"></div></div>`).join('') +
      '</div>').join('');
    el.dataset.n = n;
  }
  function renderTiles(sd) {
    const b = S.board, el = sd === 'bull' ? $('#tilesBull') : $('#tilesBear');
    const n = b.rules.board;
    if (+el.dataset.n !== n) buildTiles(el, n);
    const list = b.boards[sd], picks = new Set(b.picks[sd]), entered = new Set(b.entered);
    el.querySelectorAll('.tile').forEach(t => {
      const k = +t.dataset.rank, sym = list[k - 1], x = sym && S.by[sym];
      if (!x) { t.className = 'tile empty'; t.removeAttribute('data-s'); $('.t-st', t).hidden = true; return; }
      if (t.dataset.s && t.dataset.s !== sym) { t.classList.remove('swap'); void t.offsetWidth; t.classList.add('swap'); }
      t.dataset.s = sym;
      t.classList.remove('empty');
      t.classList.toggle('pick', picks.has(sym));
      t.classList.toggle('enter', entered.has(sym));
      $('.sym', t).textContent = sym;
      const lg = $('.t-logo', t);
      if (lg) {
        lg.textContent = initials(sym);
        lg.style.background = `linear-gradient(135deg,hsl(${hue(sym)} 70% 50%),hsl(${hue(sym)} 70% 30%))`;
      }
      const c = $('.t-chg', t); c.textContent = pct(x.chg); c.className = 't-chg ' + (x.chg >= 0 ? 'up' : 'dn');
      $('.t-bu', t).innerHTML = x.bu ? esc(x.bu) + (k <= 3 ? `<span class="dots">${dots(x.cv)}</span>` : '') : '';
      $('.t-bu', t).style.display = x.bu ? '' : 'none';
      const dr = $('.dr', t);
      dr.textContent = x.dr ? (x.dr > 0 ? '▲' + x.dr : '▼' + -x.dr) : '';
      dr.className = 'dr ' + (x.dr > 0 ? 'up' : 'dn');
      $('.t-px', t).textContent = px(x.ltp);
      renderTileStatus($('.t-st', t), sym, b.details[sym] && b.details[sym].setup, k);
      drawProfile($('canvas', t), b.details[sym], x);
    });
  }
  // Plan status pill on a tile. Shown only once a zone (plan) has formed for the stock.
  // Ranks 8-20 have small tiles, so they get the short label.
  function renderTileStatus(el, sym, s, rank) {
    const st = planStatus(s);
    if (!st) { el.hidden = true; el.removeAttribute('data-st'); return; }
    el.hidden = false;
    el.textContent = rank > 7 ? ST_SHORT[st] : st;
    el.className = 'st t-st ' + stCls(st);
    el.title = `${st}${s.locked ? '' : ' (not locked)'} · entry ${s.entry} ${px(Math.min(...s.zone))}–${px(Math.max(...s.zone))} · stop ${px(s.stop)} · T1 ${px(s.t1)}` +
      (s.t2 != null ? ` · T2 ${px(s.t2)}` : '');
    if (el.dataset.st && el.dataset.st !== st) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
    el.dataset.st = st;
  }
  function drawProfile(cv, det, x) {
    const { ctx, w, h } = fitCanvas(cv);
    ctx.clearRect(0, 0, w, h);
    const vp = det && det.vp;
    if (!vp) return;
    const n = vp.b.length, top = 4, bh = (h - top - 2) / n;
    vp.b.forEach(([v, u], i) => {
      const y = h - 2 - (i + 1) * bh, bw = v * w * 0.9;
      ctx.fillStyle = A(C.bullRgb, C.vp); ctx.fillRect(0, y + 1, bw * u, Math.max(1, bh - 1.5));
      ctx.fillStyle = A(C.bearRgb, C.vp); ctx.fillRect(bw * u, y + 1, bw * (1 - u), Math.max(1, bh - 1.5));
    });
    const yl = h - 2 - (x.ltp - vp.lo) / (vp.hi - vp.lo) * (h - top - 2);
    ctx.strokeStyle = A(C.ink, 0.6); ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, yl); ctx.lineTo(w, yl); ctx.stroke(); ctx.setLineDash([]);
    const g = ctx.createLinearGradient(0, 0, w, 0); // shade the left side so text stays legible
    g.addColorStop(0, A(C.shade, 0.35)); g.addColorStop(0.6, A(C.shade, 0));
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  }

  // ----------------------------------------------------------------- cards
  function renderCards(sd) {
    const b = S.board, el = sd === 'bull' ? $('#cardsBull') : $('#cardsBear');
    const picks = b.picks[sd], n = b.rules.picks;
    if (el.children.length !== n) el.innerHTML = Array.from({ length: n }, () => '<article class="card empty"></article>').join('');
    [...el.children].forEach((card, i) => {
      const sym = picks[i], x = sym && S.by[sym], det = sym && b.details[sym];
      if (!x || !det) {
        card.className = 'card empty'; card.removeAttribute('data-s');
        card.innerHTML = `<span>Waiting for ${sd === 'bull' ? 'bullish' : 'bearish'} movers…</span>`;
        return;
      }
      // Picks are the strongest movers; the fixed-level plan is shown when there is one.
      const s = det.setup, isB = sd === 'bull', L = s ? s.labels : { stop: '–', t1: '–', t2: '–' };
      card.className = 'card' + (s ? '' : ' noplan'); card.dataset.s = sym;
      const goal = s ? (s.t2 ?? s.t1) : null, span = s ? (Math.abs(goal - s.stop) || 1) : 1;
      const pos = s ? Math.max(0, Math.min(100, (isB ? (x.ltp - s.stop) : (s.stop - x.ltp)) / span * 100)) : 0;
      const why = det.noset || 'no plan';
      const pill = s
        ? `<span class="st ${stCls(planStatus(s))}" title="${s.locked && s.lockedAt ? 'Plan locked ' + hhmm(s.lockedAt) : 'Not locked: plans only lock during market hours'}">${esc(planStatus(s))}</span>`
        : `<span class="st" title="No fixed-level plan: ${esc(why)}">${esc(why.toUpperCase())}</span>`;
      const levels = s ? `
          <div><small>STOP · ${esc(L.stop)}</small><b class="stop">${px(s.stop)}</b></div>
          <div><small>ENTRY · ${esc(s.entry)}</small><b>${px(Math.min(...s.zone))}–${px(Math.max(...s.zone))}</b></div>
          <div><small>T1 · ${esc(L.t1)}</small><b>${px(s.t1)}</b></div>
          <div><small>T2 · ${esc(L.t2)}</small><b>${px(s.t2)}</b></div>
          <div><small>RISK</small><b>${s.riskPct == null ? '–' : s.riskPct.toFixed(2) + '%'}</b></div>
          <div><small>R:R</small><b>${s.rr == null ? '–' : '1:' + s.rr.toFixed(1)}</b></div>`
        : `<div class="cd-why"><small>NO FIXED-LEVEL PLAN</small><b>${esc(NOPLAN_TEXT[why] || why)}</b></div>
          <div><small>FROM OPEN</small><b>${pct(x.mv)}</b></div>
          <div><small>VWAP</small><b>${px(x.vw)}</b></div>`;
      card.innerHTML = `
        <div class="cd-l">
          <div class="cd-name"><span class="mono-logo" style="background:linear-gradient(135deg,hsl(${hue(sym)} 70% 50%),hsl(${hue(sym)} 70% 30%))">${esc(initials(sym))}</span>
            <div style="min-width:0"><b>${esc(sym)}</b><small>${esc(x.secName)}</small></div></div>
          <div class="cd-badge"><span class="badge">${isB ? 'BULLISH' : 'BEARISH'}</span><span class="ring" style="--v:${x.cv}"><i>${x.cv}</i></span></div>
          <div class="cd-big">${pct(x.chg)}</div>
          <div class="cd-px">₹${px(x.ltp)} <span>${sgn(x.chgAbs)}</span><em>P${x.p.toFixed(1)}</em></div>
        </div>
        <div class="cd-r">
          <div class="cd-tag">${pill}${x.bu ? `<b>${esc(x.bu)}</b>` : ''}OI ${pct(x.oiChg, 1)}</div>
          <canvas class="cd-mini"></canvas>
        </div>
        <div class="cd-lv">${levels}
        </div>
        ${s ? `<div class="cd-bar" title="Price between the stop (${esc(L.stop)}) and the last target (${esc(s.t2 != null ? L.t2 : L.t1)})"><i style="left:${pos}%"></i></div>` : '<div class="cd-bar off"></div>'}`;
      drawMini($('canvas', card), det, x);
    });
  }
  const NOPLAN_TEXT = {
    'beyond ladder': 'Price is past R3 / S3: no fixed level left ahead',
    'targets reached today': 'Every fixed level ahead was already reached today',
    'no level behind price': 'No fixed level far enough behind price for a stop',
    'no levels yet': "Waiting for yesterday's data to build the levels",
  };
  const stCls = st => ({ 'ZONE FORMED': 'new', 'T1 HIT': 'good', 'T2 HIT': 'good', STOPPED: 'bad', 'IN ZONE': 'zone' }[st] || '');
  function drawMini(cv, det, x) {
    const { ctx, w, h } = fitCanvas(cv);
    const sp = det.spark.filter(v => v != null), s = det.setup;
    if (sp.length < 2) return;
    const lv = s ? [s.stop, s.t1, s.t2, s.zone[0], s.zone[1]].filter(v => v != null) : [];
    let lo = Math.min(...sp, ...lv), hi = Math.max(...sp, ...lv);
    const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    const n = Math.max(sp.length + 6, 30);
    const X = i => 2 + i / (n - 1) * (w - 4), Y = v => h - 3 - (v - lo) / (hi - lo) * (h - 6);
    const col = side(x);
    ctx.fillStyle = A(sideRgb(x), 0.16);
    const zx = X(Math.max(0, sp.length - 12));
    if (s) ctx.fillRect(zx, Y(s.zone[1]), w - zx, Math.max(2, Y(s.zone[0]) - Y(s.zone[1])));
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, A(sideRgb(x), 0.45));
    grad.addColorStop(1, A(sideRgb(x), 0));
    ctx.beginPath(); ctx.moveTo(X(0), h);
    sp.forEach((v, i) => ctx.lineTo(X(i), Y(v))); ctx.lineTo(X(sp.length - 1), h); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath(); sp.forEach((v, i) => (i ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v))));
    ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.shadowColor = col; ctx.shadowBlur = 6 * C.glow; ctx.stroke(); ctx.shadowBlur = 0;
    const lines = s ? [[s.stop, C.yellow, 'STOP'], [s.t1, A(C.ink, 0.8), 'T1'], [s.t2, A(C.ink, 0.8), 'T2']] : [];
    ctx.font = '600 8px JetBrains Mono, monospace'; ctx.textAlign = 'right';
    const used = [];
    for (const [v, c, l] of lines) {
      if (v == null) continue;
      const y = Y(v);
      ctx.strokeStyle = c; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(zx, y); ctx.lineTo(w, y); ctx.stroke();
      if (used.some(u => Math.abs(u - y) < 9)) continue; // keep labels legible
      used.push(y);
      ctx.fillStyle = c; ctx.fillText(`${l} ${px(v)}`, w - 2, y - 2);
    }
    const lx = X(sp.length - 1), ly = Y(sp[sp.length - 1]);
    ctx.fillStyle = C.strong; ctx.beginPath(); ctx.arc(lx, ly, 2.4, 0, 7); ctx.fill();
  }

  // ----------------------------------------------------------------- sectors
  // Aligned list: gainers stacked down from the top, losers stacked down from the zero line.
  function renderSectors() {
    const b = S.board, el = $('#sectors'), g = xray.geom;
    if (!g) return;
    const top = g.y0 - g.areaTop, bottom = g.y1 - g.areaTop, zero = g.yz - g.areaTop;
    const ROW = Math.max(20, Math.min(26, (bottom - top - 12) / Math.max(1, b.sectors.length))); // shrink only if it can't fit
    const byChg = (a, c) => c.chg - a.chg;
    const ups = b.sectors.filter(s => s.chg >= 0).sort(byChg);
    const dns = b.sectors.filter(s => s.chg < 0).sort(byChg);
    const upEnd = top + ups.length * ROW;
    let dnStart = Math.max(zero + 14, upEnd + 10); // leave the origin and split line visible
    if (dnStart + dns.length * ROW > bottom) dnStart = Math.max(upEnd + 10, bottom - dns.length * ROW);
    const items = [...ups.map((s, i) => ({ s, y: top + i * ROW })), ...dns.map((s, i) => ({ s, y: dnStart + i * ROW }))];
    el.style.setProperty('--secw', Math.round(g.secW - 10) + 'px');
    const have = new Map([...el.children].map(c => [c.dataset.id, c]));
    for (const { s, y } of items) {
      let d = have.get(s.id);
      if (!d) {
        d = document.createElement('div'); d.dataset.id = s.id; el.appendChild(d);
        d.addEventListener('click', () => { S.hlSector = S.hlSector === s.id ? null : s.id; xray.rebuild(); renderSectors(); });
      }
      have.delete(s.id);
      d.className = 'sec ' + (s.chg >= 0 ? 'up' : 'dn') + (s.index ? ' idx' : '') + (S.hlSector === s.id ? ' on' : '');
      d.style.top = y + 'px';
      d.title = `${s.name}: avg ${pct(s.chg)}, ${s.up}/${s.n} up. Click to highlight.`;
      d.innerHTML = `<div class="nm"><span>${esc(s.name)}</span><b>${pct(s.chg)}</b></div><div class="cells">${s.cells.map(([sym, c]) => `<i class="${c >= 0 ? 'u' : ''}" title="${esc(sym)} ${pct(c)}"></i>`).join('')}</div>`;
    }
    have.forEach(d => d.remove());
  }

  // ----------------------------------------------------------------- x-ray canvas
  const xray = {
    cv: null, off: null, lc: null, links: [], comets: [], geom: null, sorted: [], t0: 0,
    revealKey: null, revealAt: 0,
    init() {
      this.cv = $('#xray'); this.off = document.createElement('canvas'); this.lc = document.createElement('canvas');
      requestAnimationFrame(ts => this.frame(ts));
    },
    replay() { this.revealAt = performance.now(); },
    rebuild() {
      const b = S.board; if (!b) return;
      const stage = $('#stage'), sr = stage.getBoundingClientRect(), ar = $('#xarea').getBoundingClientRect();
      this.cv.style.width = sr.width + 'px'; this.cv.style.height = stage.scrollHeight + 'px';
      const { w, h, dpr } = fitCanvas(this.cv);
      this.off.width = this.cv.width; this.off.height = this.cv.height;
      let o = this.off.getContext('2d'); o.setTransform(dpr, 0, 0, dpr, 0, 0); o.clearRect(0, 0, w, h);
      // stock lines go on their own layer so frame() can draw them in (reveal animation)
      this.lc.width = this.cv.width; this.lc.height = this.cv.height;
      const lineCtx = this.lc.getContext('2d'); lineCtx.setTransform(dpr, 0, 0, dpr, 0, 0); lineCtx.clearRect(0, 0, w, h);
      const L = ar.left - sr.left, T = ar.top - sr.top, W = ar.width, Hh = ar.height;
      const secW = Math.round(Math.max(160, Math.min(200, W * 0.42)));
      const g = this.geom = {
        areaTop: T, left: L, right: L + W, axisX: L + 10, colX: L + W - 40, colW: 30,
        y0: T + 18, y1: T + Hh - 24, secW,
      };
      g.x0 = g.axisX + 14; // lines start at the open, under the sector list
      g.x1 = g.colX - 8;
      const plotW = g.x1 - g.x0;
      g.xf = g.x1 - Math.max(36, Math.min(80, plotW * 0.14)); // "now": lines then curve into their rank row
      const n = b.stocks.length, H = g.y1 - g.y0, rowH = H / n;
      g.yz = g.y0 + (b.counts.bull / Math.max(1, n)) * H; // split matches the ranked column
      const yz = g.yz;
      this.sorted = b.stocks.map(x => x.sc);
      this.t0 = b.t0;
      const now = Math.min(b.status.now, b.t0 + SESSION_SEC);
      const tspan = Math.max(300, now - b.t0);
      const X = t => g.x0 + Math.max(0, Math.min(1, (t - b.t0) / tspan)) * (g.xf - g.x0);
      g.X = X;
      const rowY = i => g.y0 + (i + 0.5) * rowH;

      // Value scale (the X-Ray "fan"): every line starts at 0 at the open, and the fan opens as the
      // market spreads out. At each 5-minute step a value is scaled by the spread reached so far
      // (running max of the 97th percentile per side): the fan is narrow early, widens through the
      // morning, then each half fills evenly. Within a step the map is monotone, so order is kept.
      // Lines trace each stock's price path in ADR units; rank decides the column row.
      const hist = S.hist && S.hist.t0 === b.t0 ? (S.hist.path || S.hist.bars) : {};
      const cur = x => (x.adr ? x.mv / x.adr : x.sc);
      const KN = Math.max(0, ...b.stocks.map(x => (hist[x.s] || []).length)); // step KN = now
      const valAt = (x, k) => (k >= KN ? cur(x) : (hist[x.s] || [])[k]);
      const q97 = a => { if (!a.length) return 0; a.sort((m, c) => m - c); return a[Math.floor(0.97 * (a.length - 1))]; };
      const sp = new Float64Array(KN + 1), sn = new Float64Array(KN + 1);
      for (let k = 0; k <= KN; k++) {
        const p = [], q = [];
        for (const x of b.stocks) { const v = valAt(x, k); if (v == null) continue; if (v > 0) p.push(v); else if (v < 0) q.push(-v); }
        sp[k] = Math.max(k ? sp[k - 1] : 0, q97(p));
        sn[k] = Math.max(k ? sn[k - 1] : 0, q97(q));
      }
      const SP = sp[KN] || 1, SN = sn[KN] || 1, KC = 0.35, GN = Math.asinh(1.12 / KC), pad = 4;
      const shape = u => Math.min(1, Math.asinh(Math.max(0, u) / KC) / GN); // spreads small moves out
      // Fan opening at step k: how far the market has spread so far, times a time ramp, so the fan
      // starts as a thin wedge at the open and keeps widening into the late morning.
      const envK = (k, up) => {
        const s = up ? sp[k] : sn[k], S = up ? SP : SN, tf = (k + 1) / (KN + 1);
        return Math.max(0, Math.min(1, s / S)) * Math.pow(Math.min(1, tf / 0.6), 0.7);
      };
      const yAt = (v, k) => {
        k = Math.max(0, Math.min(KN, k));
        if (v >= 0) { const s = sp[k]; return s ? yz - envK(k, true) * shape(v / s) * (yz - g.y0 - pad) : yz; }
        const s = sn[k]; return s ? yz + envK(k, false) * shape(-v / s) * (g.y1 - yz - pad) : yz;
      };
      const yv = v => yAt(v, KN);
      this.yv = yv;
      const light = theme() === 'light';

      // panel + side tint
      const RAD = 14;
      const panel = () => { o.beginPath(); if (o.roundRect) o.roundRect(L + 0.5, T + 0.5, W - 1, Hh - 1, RAD); else o.rect(L + 0.5, T + 0.5, W - 1, Hh - 1); };
      o.fillStyle = C.plot; panel(); o.fill();
      const tb = o.createLinearGradient(0, g.y0, 0, yz);
      tb.addColorStop(0, A(C.bullRgb, light ? 0.04 : 0.07)); tb.addColorStop(1, A(C.bullRgb, 0));
      o.fillStyle = tb; o.fillRect(g.x0, g.y0, g.x1 - g.x0, yz - g.y0);
      const tr = o.createLinearGradient(0, yz, 0, g.y1);
      tr.addColorStop(0, A(C.bearRgb, 0)); tr.addColorStop(1, A(C.bearRgb, light ? 0.04 : 0.07));
      o.fillStyle = tr; o.fillRect(g.x0, yz, g.x1 - g.x0, g.y1 - yz);
      o.strokeStyle = C.grid; o.lineWidth = 1; panel(); o.stroke();
      // chart-paper grid: horizontal rules, vertical rule every 15 minutes, stronger on the hour
      o.lineWidth = 1;
      const rows = 16;
      for (let i = 1; i < rows; i++) {
        const y = Math.round(g.y0 + i * H / rows) + 0.5;
        o.strokeStyle = A(C.ink, light ? 0.05 : 0.035); o.beginPath(); o.moveTo(g.x0, y); o.lineTo(g.x1, y); o.stroke();
      }
      for (let t = b.t0 + 900; t < now; t += 900) {
        const x = Math.round(X(t)) + 0.5, hour = (t - b.t0 + 900) % 3600 === 0;
        o.strokeStyle = A(C.ink, hour ? (light ? 0.13 : 0.08) : (light ? 0.05 : 0.035));
        o.beginPath(); o.moveTo(x, g.y0); o.lineTo(x, g.y1); o.stroke();
      }
      // opening 15 minutes
      o.fillStyle = A('61,123,255', light ? 0.05 : 0.07); o.fillRect(X(b.t0), g.y0, Math.max(2, X(b.t0 + 900) - X(b.t0)), H);
      // hour labels
      o.font = '500 9px JetBrains Mono, monospace'; o.textAlign = 'center'; o.fillStyle = C.muted;
      for (let t = b.t0 + 2700; t < now; t += 3600) if (g.xf - X(t) > 34) o.fillText(hhmm(t), X(t), g.y1 + 14);
      o.setLineDash([2, 4]);
      o.strokeStyle = A(C.ink, 0.25); o.beginPath(); o.moveTo(g.xf, g.y0); o.lineTo(g.xf, g.y1); o.stroke();
      o.setLineDash([]);
      o.fillStyle = C.strong; o.font = '700 9.5px JetBrains Mono, monospace'; o.fillText(hhmm(b.status.now), g.xf, g.y1 + 14);
      // split line + side rail (no axis numbers)
      o.strokeStyle = A(C.ink, light ? 0.55 : 0.3); o.lineWidth = 1;
      o.beginPath(); o.moveTo(g.axisX, yz + 0.5); o.lineTo(g.right - 4, yz + 0.5); o.stroke();
      o.fillStyle = C.bull; o.fillRect(g.axisX, g.y0, 3, yz - g.y0);
      o.fillStyle = C.bear; o.fillRect(g.axisX, yz, 3, g.y1 - yz);

      // stock lines: smooth curve from the open to now, then a bend into the stock's rank row
      const boardSet = new Set([...b.boards.bull, ...b.boards.bear]);
      const pickSet = new Set([...b.picks.bull, ...b.picks.bear]);
      const rankIdx = new Map(b.stocks.map((x, i) => [x.s, i]));
      const pathOf = x => {
        const pts = [[X(b.t0), yz]];
        (hist[x.s] || []).forEach((v, k) => { if (v != null) pts.push([X(b.t0 + (k + 1) * 300), yAt(v, k)]); });
        pts.push([X(now), yv(cur(x))]);
        return pts;
      };
      // ---- everything from here to the ranked column is drawn on the line layer
      const baseCtx = o; o = lineCtx;
      // fan envelope: soft fill showing how far each side has opened at every step
      const envPts = sgn => {
        const out = [[X(b.t0), yz]];
        for (let k = 0; k <= KN; k++) {
          const t = k >= KN ? now : b.t0 + (k + 1) * 300;
          out.push([X(t), sgn > 0 ? yz - envK(k, true) * (yz - g.y0 - pad) : yz + envK(k, false) * (g.y1 - yz - pad)]);
        }
        return out;
      };
      for (const sgn of [1, -1]) {
        const pts = envPts(sgn), rgb = sgn > 0 ? C.bullRgb : C.bearRgb;
        const gr = o.createLinearGradient(0, sgn > 0 ? g.y0 : g.y1, 0, yz);
        gr.addColorStop(0, A(rgb, light ? 0.075 : 0.07)); gr.addColorStop(1, A(rgb, light ? 0.015 : 0.01));
        o.beginPath(); o.moveTo(pts[0][0], pts[0][1]);
        pts.forEach(p => o.lineTo(p[0], p[1]));
        o.lineTo(pts[pts.length - 1][0], yz); o.closePath();
        o.fillStyle = gr; o.fill();
        o.strokeStyle = A(rgb, light ? 0.22 : 0.3); o.lineWidth = 1; o.setLineDash([3, 3]);
        o.beginPath(); pts.forEach((p, i) => (i ? o.lineTo(p[0], p[1]) : o.moveTo(p[0], p[1]))); o.stroke(); o.setLineDash([]);
      }
      const trace = (pts, endY) => {
        o.beginPath(); o.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
          o.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
        }
        const last = pts[pts.length - 1];
        o.lineTo(last[0], last[1]);
        if (endY != null) {
          const mx = (last[0] + g.colX) / 2;
          o.bezierCurveTo(mx, last[1], mx, endY, g.colX - 2, endY);
        }
        o.stroke();
      };
      const hl = S.hlSector;
      const inHl = x => hl && (hl === 'NIFTY_50' ? x.n50 : x.sec === hl);
      o.lineJoin = 'round'; o.lineCap = 'round';
      // background crowd: additive blending in dark mode gives the x-ray density glow
      o.globalCompositeOperation = theme() === 'dark' ? 'lighter' : 'source-over';
      for (const x of b.stocks) {
        if (boardSet.has(x.s) || inHl(x)) continue;
        o.strokeStyle = A(sideRgb(x), hl ? 0.03 : (light ? C.dim : 0.12));
        o.lineWidth = light ? 0.65 : 0.95; trace(pathOf(x), rowY(rankIdx.get(x.s)));
      }
      o.globalCompositeOperation = 'source-over';
      const front = b.stocks.filter(x => boardSet.has(x.s) || inHl(x));
      front.sort((a, c) => (pickSet.has(a.s) ? 1 : 0) - (pickSet.has(c.s) ? 1 : 0)); // picks on top
      this.comets = [];
      const topSet = new Set([...b.boards.bull.slice(0, 5), ...b.boards.bear.slice(0, 5)]);
      for (const x of front) {
        const pk = pickSet.has(x.s), isHl = inHl(x) && !boardSet.has(x.s);
        const pts = pathOf(x), endY = rowY(rankIdx.get(x.s));
        o.globalAlpha = hl && !inHl(x) ? 0.25 : 1;
        // soft halo, then the crisp line
        if (pk || !light) {
          o.strokeStyle = A(isHl ? C.ink : sideRgb(x), pk ? (light ? 0.1 : 0.22) : 0.12);
          o.lineWidth = pk ? 5 : 4; trace(pts, endY);
        }
        o.strokeStyle = isHl ? A(C.ink, 0.8) : (light ? A(sideRgb(x), pk ? 0.9 : 0.4) : side(x));
        o.lineWidth = pk ? (light ? 1.5 : 2.1) : (light ? 0.8 : 1.25); o.shadowColor = side(x); o.shadowBlur = (pk ? 10 : 4) * C.glow;
        trace(pts, endY); o.shadowBlur = 0;
        if ((pk || topSet.has(x.s)) && !hl) { // light streaks travel along the leaders' paths
          const path = [...pts, [(pts[pts.length - 1][0] + g.colX) / 2, (pts[pts.length - 1][1] + endY) / 2], [g.colX - 2, endY]];
          const cum = [0];
          for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
          this.comets.push({ path, cum, len: cum[cum.length - 1], col: side(x), pick: pk, sp: pk ? 0.16 : 0.11, ph: (hue(x.s) % 100) / 100 });
        }
      }
      o.globalAlpha = 1;
      // NIFTY 50 basket average (index reference)
      const n50 = b.stocks.filter(x => x.n50);
      if (n50.length) {
        const k = Math.max(0, ...n50.map(x => (hist[x.s] || []).length));
        const pts = [[X(b.t0), yz]];
        for (let i = 0; i < k; i++) {
          const vals = n50.map(x => (hist[x.s] || [])[i]).filter(v => v != null);
          if (vals.length) pts.push([X(b.t0 + (i + 1) * 300), yAt(vals.reduce((a, c) => a + c, 0) / vals.length, i)]);
        }
        pts.push([X(now), yv(n50.reduce((a, x) => a + cur(x), 0) / n50.length)]);
        o.strokeStyle = A('61,123,255', 0.2); o.lineWidth = 5; trace(pts, null);
        o.strokeStyle = C.blue; o.lineWidth = 1.7; o.shadowColor = C.blue; o.shadowBlur = 8 * C.glow; trace(pts, null); o.shadowBlur = 0;
        const e = pts[pts.length - 1];
        o.fillStyle = C.blue; o.textAlign = 'right'; o.font = '700 9px JetBrains Mono, monospace';
        o.fillText('NIFTY 50', e[0] - 6, e[1] - 6);
        o.beginPath(); o.arc(e[0], e[1], 2.5, 0, 7); o.fill();
      }
      o = baseCtx; // ---- back to the base layer
      // replay the draw-in on first load and on theme change
      if (this.revealKey !== theme()) { this.revealKey = theme(); this.revealAt = performance.now(); }
      // ranked column
      const maxAbs = Math.max(1e-6, ...b.stocks.map(x => Math.abs(x.sc)));
      o.fillStyle = A(C.ink, 0.04); o.fillRect(g.colX - 2, g.y0, g.colW + 4, H);
      b.stocks.forEach((x, i) => {
        const y = g.y0 + i * rowH, onB = boardSet.has(x.s);
        o.fillStyle = side(x); o.globalAlpha = onB ? 1 : 0.35;
        o.fillRect(g.colX, y, Math.max(1.5, Math.abs(x.sc) / maxAbs * g.colW), Math.max(0.8, rowH - 0.4));
      });
      o.globalAlpha = 1;
      const nb = b.boards.bull.length, nr = b.boards.bear.length;
      o.lineWidth = 1;
      if (nb) { o.strokeStyle = C.bull; o.shadowColor = C.bull; o.shadowBlur = 8 * C.glow; o.strokeRect(g.colX - 3.5, g.y0 - 0.5, g.colW + 7, nb * rowH + 1); }
      if (nr) { o.strokeStyle = C.bear; o.shadowColor = C.bear; o.strokeRect(g.colX - 3.5, g.y1 - nr * rowH - 0.5, g.colW + 7, nr * rowH + 1); }
      o.shadowBlur = 0;
      o.fillStyle = C.muted; o.textAlign = 'center'; o.font = '600 8.5px JetBrains Mono, monospace';
      o.fillText(String(n), g.colX + g.colW / 2, g.y0 - 6);
      // flow links: column rows -> tiles -> pick cards
      this.links = [];
      const stageRect = sr;
      const rel = el => { const r = el.getBoundingClientRect(); return { l: r.left - stageRect.left, t: r.top - stageRect.top, w: r.width, h: r.height }; };
      const tilesRight = rel($('#tilesBull')).l > g.right;
      if (tilesRight) {
        for (const sd of ['bull', 'bear']) {
          const tiles = sd === 'bull' ? $('#tilesBull') : $('#tilesBear');
          const cards = sd === 'bull' ? $('#cardsBull') : $('#cardsBear');
          b.boards[sd].forEach((sym, k) => {
            const i = sd === 'bull' ? k : n - 1 - k;
            const tile = tiles.querySelector(`.tile[data-rank="${k + 1}"]`); if (!tile) return;
            const r = rel(tile);
            const p0 = [g.colX + g.colW + 3, g.y0 + (i + 0.5) * rowH], p3 = [r.l, r.t + r.h / 2];
            const dx = (p3[0] - p0[0]) * 0.5;
            this.links.push({ p: [p0, [p0[0] + dx, p0[1]], [p3[0] - dx, p3[1]], p3], col: sd === 'bull' ? C.bull : C.bear, w: k < 3 ? 1.6 : 0.9, sp: 0.18 + (k % 3) * 0.04, ph: k * 0.37 });
          });
          b.picks[sd].forEach((sym, j) => {
            const tile = tiles.querySelector(`.tile[data-s="${CSS.escape(sym)}"]`), card = cards.children[j];
            if (!tile || !card) return;
            const a = rel(tile), c = rel(card);
            const p0 = [a.l + a.w, a.t + a.h / 2], p3 = [c.l, c.t + c.h / 2], dx = (p3[0] - p0[0]) * 0.5;
            this.links.push({ p: [p0, [p0[0] + dx, p0[1]], [p3[0] - dx, p3[1]], p3], col: sd === 'bull' ? C.bull : C.bear, w: 2.2, sp: 0.35, ph: j * 0.3, card: true });
          });
        }
      }
      for (const lk of this.links) {
        const [p0, p1, p2, p3] = lk.p;
        const gr = o.createLinearGradient(p0[0], 0, p3[0], 0);
        gr.addColorStop(0, lk.col + '22'); gr.addColorStop(0.5, lk.col + (lk.card ? 'cc' : '88')); gr.addColorStop(1, lk.col + 'ee');
        o.strokeStyle = gr; o.lineWidth = lk.w; o.shadowColor = lk.col; o.shadowBlur = (lk.card ? 12 : 4) * C.glow;
        o.beginPath(); o.moveTo(...p0); o.bezierCurveTo(...p1, ...p2, ...p3); o.stroke();
      }
      o.shadowBlur = 0;
      // blue split connector: column zero -> gap between bull and bear tiles
      if (tilesRight) {
        const rb = rel($('#tilesBull')), rr = rel($('#tilesBear')), cb = rel($('#cardsBull'));
        const p0 = [g.colX + g.colW + 3, yz], gy = (rb.t + rb.h + rr.t) / 2, p3 = [rb.l, gy], dx = (p3[0] - p0[0]) * 0.5;
        o.strokeStyle = C.blue; o.lineWidth = 2; o.shadowColor = C.blue; o.shadowBlur = 6 * C.glow;
        o.beginPath(); o.moveTo(...p0); o.bezierCurveTo(p0[0] + dx, p0[1], p3[0] - dx, gy, ...p3); o.lineTo(cb.l - 6, gy); o.stroke();
        o.shadowBlur = 0;
        const n50s = b.sectors.find(s => s.index);
        o.fillStyle = C.blue; o.beginPath(); o.arc(p0[0], p0[1], 3.5, 0, 7); o.fill();
        if (n50s) {
          o.font = '700 9px JetBrains Mono, monospace'; o.textAlign = 'left';
          o.fillText(pct(n50s.chg), p0[0] + 6, p0[1] - 5);
        }
      }
      // origin: every stock starts at 0 at the open
      o.fillStyle = C.strong; o.beginPath(); o.arc(X(b.t0), yz, 3.2, 0, 7); o.fill();
      this.ends = b.stocks.filter(x => pickSet.has(x.s)).map(x => ({ x: X(now), y: yv(cur(x)), col: side(x) }));
    },
    frame(ts) {
      requestAnimationFrame(t => this.frame(t));
      const g = this.geom; if (!g || !this.cv.width) return;
      const ctx = this.cv.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.cv.width, this.cv.height);
      ctx.drawImage(this.off, 0, 0);
      const dpr = this.cv.width / this.cv.clientWidth;
      const s = ts / 1000, lt = theme() === 'light';
      // draw-in: the fan grows from the open (left) to now, then bends into the column
      const prog = RM ? 1 : Math.max(0, Math.min(1, (performance.now() - this.revealAt) / 2400));
      const ease = 1 - Math.pow(1 - prog, 3);
      const rx = g.x0 + ease * (g.colX - g.x0);
      if (prog >= 1) ctx.drawImage(this.lc, 0, 0);
      else {
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, Math.round(rx * dpr), this.cv.height); ctx.clip();
        ctx.drawImage(this.lc, 0, 0); ctx.restore();
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (prog < 1) { // glowing leading edge of the draw-in
        const eg = ctx.createLinearGradient(rx - 36, 0, rx, 0);
        eg.addColorStop(0, A(C.sweep, 0)); eg.addColorStop(1, A(C.sweep, lt ? 0.12 : 0.2));
        ctx.fillStyle = eg; ctx.fillRect(rx - 36, g.y0, 36, g.y1 - g.y0);
        ctx.fillStyle = A(C.ink, lt ? 0.35 : 0.6); ctx.fillRect(rx, g.y0, 1, g.y1 - g.y0);
      } else if (!RM) {
        // slow x-ray sweep across the plot
        const span = g.xf - g.x0, sx = g.x0 + ((s / 7) % 1) * span;
        const gr = ctx.createLinearGradient(sx - 70, 0, sx, 0);
        gr.addColorStop(0, A(C.sweep, 0)); gr.addColorStop(1, A(C.sweep, lt ? 0.045 : 0.10));
        ctx.fillStyle = gr; ctx.fillRect(sx - 70, g.y0, 70, g.y1 - g.y0);
        ctx.fillStyle = A(C.sweep, lt ? 0.18 : 0.4); ctx.fillRect(sx, g.y0, 1, g.y1 - g.y0);
        // light streaks along the leaders' paths (open -> now -> column)
        for (const c of this.comets) {
          const d0 = ((s * c.sp + c.ph) % 1) * c.len;
          const n = c.pick ? 14 : 10;
          for (let j = 0; j < n; j++) {
            const d = d0 - j * 3.2; if (d < 0) break;
            const [x, y] = along(c, d);
            ctx.globalAlpha = (1 - j / n) * (c.pick ? 0.95 : 0.7);
            ctx.fillStyle = j === 0 && !lt ? '#ffffff' : c.col;
            ctx.beginPath(); ctx.arc(x, y, (c.pick ? 2.4 : 1.7) * (1 - j / (n * 1.4)), 0, 7); ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      }
      // origin ripple: every stock starts here at the open
      if (!RM) {
        const ox = g.X ? g.X(this.t0) : g.x0, ph = (s * 0.6) % 1;
        ctx.strokeStyle = A(C.ink, 0.45 * (1 - ph)); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(ox, g.yz, 3 + ph * 12, 0, 7); ctx.stroke();
      }
      // particles on flow links
      for (const lk of this.links) {
        for (let q = 0; q < (lk.card ? 3 : 2); q++) {
          const u = (s * lk.sp + lk.ph + q / (lk.card ? 3 : 2)) % 1;
          const [x, y] = bez(lk.p, u);
          ctx.fillStyle = C.dot || lk.col; ctx.shadowColor = lk.col; ctx.shadowBlur = 10 * C.glow;
          ctx.beginPath(); ctx.arc(x, y, lk.card ? 2 : 1.4, 0, 7); ctx.fill();
        }
      }
      ctx.shadowBlur = 0;
      // pulsing ends of pick lines
      const r = 3 + 3 * ((s * 0.9) % 1);
      for (const e of this.ends || []) {
        ctx.strokeStyle = e.col; ctx.globalAlpha = 1 - ((s * 0.9) % 1); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(e.x, e.y, r, 0, 7); ctx.stroke(); ctx.globalAlpha = 1;
        ctx.fillStyle = C.dot || e.col; ctx.beginPath(); ctx.arc(e.x, e.y, 2, 0, 7); ctx.fill();
      }
    },
  };
  function along(c, d) { // point at distance d along a polyline (binary search on cumulative length)
    let lo = 1, hi = c.cum.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (c.cum[m] < d) lo = m + 1; else hi = m; }
    const a = c.path[lo - 1], z = c.path[lo], seg = (c.cum[lo] - c.cum[lo - 1]) || 1, f = (d - c.cum[lo - 1]) / seg;
    return [a[0] + (z[0] - a[0]) * f, a[1] + (z[1] - a[1]) * f];
  }
  function bez(p, u) {
    const v = 1 - u, a = v * v * v, b = 3 * v * v * u, c = 3 * v * u * u, d = u * u * u;
    return [a * p[0][0] + b * p[1][0] + c * p[2][0] + d * p[3][0], a * p[0][1] + b * p[1][1] + c * p[2][1] + d * p[3][1]];
  }

  // ----------------------------------------------------------------- market picture strip
  const pulse = {
    draw() {
      const b = S.board, cv = $('#pulse'); if (!b) return;
      const { ctx, w, h } = fitCanvas(cv);
      ctx.clearRect(0, 0, w, h);
      const padL = 96, padR = 96, mid = h / 2 + 4;
      const m = Math.max(1, Math.ceil(Math.max(...b.stocks.map(x => Math.abs(x.chg)))));
      const X = v => padL + (v + m) / (2 * m) * (w - padL - padR);
      ctx.strokeStyle = A(C.ink, 0.2); ctx.beginPath(); ctx.moveTo(padL, mid); ctx.lineTo(w - padR, mid); ctx.stroke();
      ctx.font = '500 8px JetBrains Mono, monospace'; ctx.textAlign = 'center'; ctx.fillStyle = C.muted;
      for (let v = -m; v <= m; v += Math.max(1, Math.round(m / 3))) { ctx.fillRect(X(v), mid - 2, 1, 4); ctx.fillText((v > 0 ? '+' : '') + v + '%', X(v), h - 1); }
      const board = new Set([...b.boards.bull, ...b.boards.bear]), picks = new Set([...b.picks.bull, ...b.picks.bear]);
      const stack = {};
      const order = [...b.stocks].sort((a, c) => Math.abs(a.sc) - Math.abs(c.sc));
      for (const x of order) {
        const bx = Math.round(X(x.chg) / 4), key = x.side + bx, k = (stack[key] = (stack[key] || 0) + 1);
        const y = x.side === 'bull' ? mid - 4 - (k - 1) * 3.2 : mid + 4 + (k - 1) * 3.2;
        if (y < 2 || y > h - 10) continue;
        const cx = X(x.chg), col = x.ev ? C.amber : side(x), on = board.has(x.s);
        ctx.fillStyle = col; ctx.globalAlpha = on ? 1 : 0.5; ctx.shadowColor = col; ctx.shadowBlur = on ? 8 * C.glow : 0;
        ctx.beginPath(); ctx.arc(cx, y, on ? 2.2 : 1.4, 0, 7); ctx.fill();
        if (picks.has(x.s)) { ctx.strokeStyle = C.strong; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, y, 4.2, 0, 7); ctx.stroke(); }
      }
      ctx.globalAlpha = 1; ctx.shadowBlur = 0;
      const tag = (s, x, align) => {
        if (!s) return;
        ctx.textAlign = align; ctx.font = '700 9px Inter Tight, sans-serif';
        ctx.fillStyle = s.chg >= 0 ? C.bull : C.bear; ctx.fillText(s.name, x, mid - 3);
        ctx.font = '600 9px JetBrains Mono, monospace'; ctx.fillText(pct(s.chg), x, mid + 9);
      };
      tag(b.lag, 4, 'left'); tag(b.lead, w - 4, 'right');
    },
  };

  // ----------------------------------------------------------------- popup chart
  async function getChart(sym, maxAge = 4000) {
    const c = S.charts[sym];
    if (c && Date.now() - c.at < maxAge) return c.data;
    const r = await fetch('/api/chart/' + encodeURIComponent(sym), { cache: 'no-store' });
    if (!r.ok) throw new Error('chart ' + r.status);
    const data = await r.json();
    S.charts[sym] = { at: Date.now(), data };
    return data;
  }
  let hoverTimer = null, hideTimer = null;
  function schedulePop(sym, el) {
    clearTimeout(hideTimer); clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => openPop(sym, el, false), 120);
  }
  function scheduleHide() {
    clearTimeout(hoverTimer);
    if (S.pop && S.pop.pinned) return;
    hideTimer = setTimeout(closePop, 220);
  }
  function closePop() { $('#pop').hidden = true; S.pop = null; }
  async function openPop(sym, anchor, pinned) {
    S.pop = { sym, anchor, pinned };
    try { renderPop(await getChart(sym, pinned ? 0 : 4000)); } catch (e) { console.warn('popup', sym, e); }
  }
  async function refreshPop() {
    const p = S.pop; if (!p) return;
    try { const d = await getChart(p.sym); if (S.pop && S.pop.sym === p.sym) renderPop(d); } catch (e) { /* ignore */ }
  }
  function renderPop(d) {
    const p = S.pop; if (!p) return;
    const x = S.by[d.stock.s] || d.stock, s = d.setup, el = $('#pop'), isB = x.side === 'bull';
    el.className = 'pop ' + x.side + (p.pinned ? ' pinned' : '');
    const L = s ? s.labels : { stop: '–', t1: '–', t2: '–' };
    const row = (k, v, cls = '') => `<div><small>${k}</small><span class="${cls}">${v}</span></div>`;
    el.innerHTML = `<button class="p-close" aria-label="Close">×</button>
      <div class="p-head"><span class="mono-logo" style="background:linear-gradient(135deg,hsl(${hue(x.s)} 70% 50%),hsl(${hue(x.s)} 70% 30%))">${esc(initials(x.s))}</span>
        <div><b>${esc(x.s)}</b><small>${esc(x.s)} · ${esc(x.secName)}</small></div><canvas class="p-spark"></canvas></div>
      <div class="p-px"><b>₹${px(x.ltp)}</b><span class="${x.chg >= 0 ? 'up' : 'dn'}">${pct(x.chg)} · ${sgn(x.chgAbs)}</span></div>
      <div class="p-grid">
        ${row('RANK', `p${x.p.toFixed(1)} · #${x.r}/${x.sideN}`)}
        ${row('CONV', `${x.cv} <span class="${isB ? 'up' : 'dn'}">${dots(x.cv)}</span>`)}
        ${row('OI', `${pct(x.oiChg, 1)} · ${esc(x.bu || '–')}`)}
        ${row('ΔOI', `${big(x.oiAbs)} · ${x.av == null ? '–' : x.av ? '▲ above VWAP' : '▼ below VWAP'}`)}
        ${row('VWAP', px(x.vw))}
        ${row('ENTRY', s ? `${esc(s.entry)} ${px(Math.min(...s.zone))}–${px(Math.max(...s.zone))}` : '–')}
        ${row('Z / STOP', s ? `${px(s.z)} · <span class="hl">${px(s.stop)} ${esc(L.stop)}</span>` : '–')}
        ${row('T1 / T2', s ? `${px(s.t1)} ${esc(L.t1)} · ${px(s.t2)} ${esc(L.t2)}` : '–')}
        ${row('PLAN', s ? `<span class="st ${stCls(planStatus(s))}">${esc(planStatus(s))}</span> · R:R ${s.rr != null ? '1:' + s.rr.toFixed(1) : '–'}${s.locked && s.lockedAt ? ' · 🔒 ' + hhmm(s.lockedAt) : ' · not locked'}` : esc(d.noset ? 'no plan · ' + d.noset : '–'))}
        ${row('RULE', esc(x.rule || '–'), (x.rule || '').startsWith('PICK') ? (isB ? 'up' : 'dn') : '')}
      </div>
      <canvas class="p-chart"></canvas>`;
    $('.p-close', el).onclick = closePop;
    el.hidden = false;
    position(el, p.anchor);
    drawSpark($('.p-spark', el), d.candles.map(c => c[4]), side(x));
    drawChart($('.p-chart', el), d, x);
  }
  function position(el, anchor) {
    if (window.innerWidth <= 1100) return; // CSS bottom sheet
    const w = el.offsetWidth, h = el.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    let left, top;
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      left = r.left - w - 12 >= 8 ? r.left - w - 12 : Math.min(vw - w - 8, r.right + 12);
      top = r.top + r.height / 2 - h / 2;
    } else { left = (vw - w) / 2; top = (vh - h) / 2; }
    el.style.left = Math.max(8, left) + 'px';
    el.style.top = Math.max(8, Math.min(vh - h - 8, top)) + 'px';
  }
  function drawSpark(cv, arr, col) {
    const { ctx, w, h } = fitCanvas(cv);
    if (arr.length < 2) return;
    const lo = Math.min(...arr), hi = Math.max(...arr) + 1e-9;
    ctx.beginPath(); arr.forEach((v, i) => { const X = i / (arr.length - 1) * w, Y = h - 2 - (v - lo) / (hi - lo) * (h - 4); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
    ctx.strokeStyle = col; ctx.lineWidth = 1.3; ctx.stroke();
  }
  function drawChart(cv, d, x) {
    const { ctx, w, h } = fitCanvas(cv);
    ctx.clearRect(0, 0, w, h);
    const cs = d.candles, n = cs.length, s = d.setup;
    if (!n) { ctx.fillStyle = C.muted; ctx.fillText('No candles yet', 10, 20); return; }
    const padL = 6, padR = 118, padT = 12, padB = 20;
    const slots = Math.max(n + 3, 20);
    const cw = (w - padL - padR) / slots;
    const idx = t => Math.round((t - cs[0][0]) / 300);
    const Xi = i => padL + (i + 0.5) * cw;
    let lo = Math.min(...cs.map(c => c[3])), hi = Math.max(...cs.map(c => c[2]));
    const lv = s ? [s.stop, s.t1, s.t2].filter(v => v != null) : [];
    const span0 = hi - lo || hi * 0.01;
    for (const v of lv) { if (v < lo && lo - v < span0 * 0.8) lo = v; if (v > hi && v - hi < span0 * 0.8) hi = v; }
    const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;
    const Y = v => padT + (hi - v) / (hi - lo) * (h - padT - padB);
    const R = w - padR;
    // grid + hour labels
    ctx.font = '500 9px JetBrains Mono, monospace'; ctx.fillStyle = C.muted; ctx.textAlign = 'center';
    cs.forEach((c, i) => {
      const m = new Date(c[0] * 1000); const ist = (m.getUTCHours() * 60 + m.getUTCMinutes() + 330) % 1440;
      if (ist % 60 === 0) {
        ctx.strokeStyle = C.grid; ctx.beginPath(); ctx.moveTo(Xi(i), padT); ctx.lineTo(Xi(i), h - padB); ctx.stroke();
        ctx.fillText(hhmm(c[0]), Xi(i), h - 5);
      }
    });
    // earlier setups (each over its own part of the day)
    const cur = s && s.ob;
    for (const ob of d.obs) {
      const isCur = cur && ob.t0 === cur.t0 && ob.dir === s.dir;
      if (isCur) continue;
      const i0 = idx(ob.t0), i1 = ob.until ? idx(ob.until) : n - 1;
      if (Y(ob.hi) > h || Y(ob.lo) < 0) continue;
      const orgb = ob.dir === 'bull' ? C.bullRgb : C.bearRgb;
      ctx.fillStyle = A(orgb, 0.10);
      ctx.strokeStyle = A(orgb, 0.38);
      const xa = Xi(i0) - cw / 2, xb = Xi(i1) + cw / 2;
      ctx.fillRect(xa, Y(ob.hi), xb - xa, Math.max(1, Y(ob.lo) - Y(ob.hi)));
      ctx.strokeRect(xa + 0.5, Y(ob.hi) + 0.5, xb - xa - 1, Math.max(1, Y(ob.lo) - Y(ob.hi)) - 1);
    }
    // area under price
    const col = side(x);
    const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
    grad.addColorStop(0, A(sideRgb(x), 0.28)); grad.addColorStop(1, A(sideRgb(x), 0));
    ctx.beginPath(); ctx.moveTo(Xi(0), h - padB); cs.forEach((c, i) => ctx.lineTo(Xi(i), Y(c[4]))); ctx.lineTo(Xi(n - 1), h - padB); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    // fixed daily ladder: every level, all day (the plan's levels are drawn stronger below)
    const used = new Set(s ? [s.labels.stop, s.labels.t1, s.labels.t2] : []); // plan levels get their own tag
    const ladderTags = [];
    if (s && s.ladder) {
      ctx.font = '600 8.5px JetBrains Mono, monospace'; ctx.textAlign = 'left';
      for (const [v, name] of s.ladder) {
        if (v < lo || v > hi) continue;
        const y = Math.round(Y(v)) + 0.5;
        ctx.strokeStyle = A(C.ink, 0.16); ctx.lineWidth = 1; ctx.setLineDash([1, 3]);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(R, y); ctx.stroke(); ctx.setLineDash([]);
        ladderTags.push({ y, name, v });
      }
    }
    // entry zone (order block or ladder band), from the lock time (or block) to now
    const fx = s ? Xi(Math.max(0, s.ob ? idx(s.ob.t0) : (s.lockedAt ? idx(s.lockedAt) : n - 6))) - cw / 2 : padL;
    if (s) {
      const srgb = s.dir === 'bull' ? C.bullRgb : C.bearRgb;
      if (cur) {
        ctx.fillStyle = A(srgb, 0.30); ctx.strokeStyle = col; ctx.lineWidth = 1;
        const xb = Xi(idx(cur.t1)) + cw / 2;
        ctx.fillRect(fx, Y(cur.hi), xb - fx, Math.max(1.5, Y(cur.lo) - Y(cur.hi)));
        ctx.strokeRect(fx + 0.5, Y(cur.hi) + 0.5, xb - fx - 1, Math.max(1.5, Y(cur.lo) - Y(cur.hi)) - 1);
      }
      ctx.fillStyle = A(srgb, 0.16);
      const zt = Y(Math.max(...s.zone)), zb = Y(Math.min(...s.zone));
      ctx.fillRect(fx, zt, R - fx, Math.max(2, zb - zt));
    }
    // VWAP
    ctx.strokeStyle = C.blue; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]); ctx.beginPath();
    let started = false;
    d.vwap.forEach((v, i) => { if (v == null) return; started ? ctx.lineTo(Xi(i), Y(v)) : ctx.moveTo(Xi(i), Y(v)); started = true; });
    ctx.stroke(); ctx.setLineDash([]);
    // candles
    const bw = Math.max(2.5, Math.min(14, cw * 0.72));
    cs.forEach(([, o, hh, l, c], i) => {
      const up = c >= o, cx = Xi(i);
      ctx.strokeStyle = ctx.fillStyle = up ? (x.side === 'bull' ? C.candleUp : C.candleUp2) : C.candleDn;
      if (i >= d.closedN) ctx.globalAlpha = 0.6; // forming bar
      ctx.beginPath(); ctx.moveTo(cx, Y(hh)); ctx.lineTo(cx, Y(l)); ctx.lineWidth = bw > 6 ? 1.5 : 1; ctx.stroke();
      ctx.fillRect(cx - bw / 2, Y(Math.max(o, c)), bw, Math.max(1, Math.abs(Y(o) - Y(c))));
      ctx.globalAlpha = 1;
    });
    // levels with right-side labels
    const labels = [];
    const level = (v, color, text, dash, fromX) => {
      if (v == null || v < lo || v > hi) return;
      const y = Y(v);
      ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash(dash || []);
      ctx.beginPath(); ctx.moveTo(fromX, y); ctx.lineTo(R, y); ctx.stroke(); ctx.setLineDash([]);
      labels.push({ y, color, text });
    };
    if (s) {
      // other ladder levels: small grey tags; plan levels: bold coloured tags
      for (const t of ladderTags) {
        if (used.has(t.name)) continue;
        labels.push({ y: t.y, color: A(C.ink, 0.5), text: `${t.name} ${px(t.v)}` });
      }
      level(s.t2, A(C.ink, 0.85), `T2 ${s.labels.t2} ${px(s.t2)}`, null, fx);
      level(s.t1, A(C.ink, 0.85), `T1 ${s.labels.t1} ${px(s.t1)}`, null, fx);
      level(s.z, col, `Z ${px(s.z)}`, null, fx);
      level(s.stop, C.yellow, `STOP ${s.labels.stop} ${px(s.stop)}`, null, fx);
    }
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) labels[i].ly = Math.max(labels[i].y, (labels[i - 1].ly ?? labels[i - 1].y) + 13);
    ctx.font = '600 10px JetBrains Mono, monospace'; ctx.textAlign = 'left';
    for (const lb of labels) {
      const y = lb.ly ?? lb.y, tw = ctx.measureText(lb.text).width;
      ctx.fillStyle = A(C.shade, 0.8); ctx.fillRect(R + 3, y - 7, tw + 6, 13);
      ctx.fillStyle = lb.color; ctx.fillText(lb.text, R + 6, y + 3);
    }
    // last price
    const ly = Y(cs[n - 1][4]), lx = Xi(n - 1);
    ctx.fillStyle = C.dot || col; ctx.shadowColor = col; ctx.shadowBlur = 10 * C.glow;
    ctx.beginPath(); ctx.arc(lx, ly, 3, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
    ctx.strokeStyle = A(C.ink, 0.6); ctx.beginPath(); ctx.arc(lx, ly, 6, 0, 7); ctx.stroke();
  }

  // ----------------------------------------------------------------- interactions
  function syncThemeButton() {
    const next = theme() === 'light' ? 'dark' : 'light', btn = $('#theme');
    btn.setAttribute('aria-label', `Switch to ${next} mode`);
    btn.title = `Switch to ${next} mode`;
  }
  function setTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('xray:theme', t); } catch (e) { /* private mode */ }
    C = THEMES[t];
    syncThemeButton();
    if (S.board) { onBoard(S.board); if (S.pop) refreshPop(); }
  }

  function bindInteractions() {
    const stage = $('#stage'), pop = $('#pop');
    syncThemeButton();
    $('#theme').addEventListener('click', () => setTheme(theme() === 'light' ? 'dark' : 'light'));
    $('#replay').addEventListener('click', () => xray.replay());
    const hit = e => e.target.closest('.tile[data-s], .card[data-s]');
    stage.addEventListener('mouseover', e => { const t = hit(e); if (t && window.innerWidth > 1100) schedulePop(t.dataset.s, t); });
    stage.addEventListener('mouseout', e => { const t = hit(e); if (t && !t.contains(e.relatedTarget)) scheduleHide(); });
    stage.addEventListener('click', e => { const t = hit(e); if (t) { clearTimeout(hoverTimer); openPop(t.dataset.s, t, true); } });
    pop.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    pop.addEventListener('mouseleave', scheduleHide);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { closePop(); $('#qres').hidden = true; }
      if (e.key === '/' && document.activeElement !== $('#q')) { e.preventDefault(); $('#q').focus(); }
    });
    document.addEventListener('click', e => {
      if (S.pop && S.pop.pinned && !pop.contains(e.target) && !hit(e) && !e.target.closest('.search')) closePop();
    });
    // search
    const q = $('#q'), res = $('#qres');
    let sel = 0, items = [];
    const show = () => {
      const v = q.value.trim().toUpperCase();
      items = v && S.board ? S.board.stocks.filter(x => x.s.includes(v)).sort((a, b) => a.s.indexOf(v) - b.s.indexOf(v)).slice(0, 8) : [];
      sel = 0;
      res.hidden = !items.length;
      res.innerHTML = items.map((x, i) => `<li role="option" aria-selected="${i === sel}" data-s="${esc(x.s)}"><span>${esc(x.s)} <small style="color:#6b7f77">${esc(x.secName)}</small></span><span class="${x.chg >= 0 ? 'up' : 'dn'}">${pct(x.chg)}</span></li>`).join('');
    };
    const pick = sym => { res.hidden = true; q.value = ''; q.blur(); openPop(sym, null, true); };
    q.addEventListener('input', show);
    q.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
        [...res.children].forEach((li, i) => li.setAttribute('aria-selected', i === sel));
      } else if (e.key === 'Enter' && items[sel]) pick(items[sel].s);
    });
    res.addEventListener('click', e => { const li = e.target.closest('li'); if (li) pick(li.dataset.s); });
    let rz;
    window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (S.board) onBoard(S.board); }, 120); });
  }

  xray.init();
  bindInteractions();
  poll();
})();
