// KairosChart: small SVG charts for apps a chat makes (Makes unit B, 2026-11-29). Kairos's own code: no third-party
// chart library was available offline, and an app may not load one from the network (decision D2).
//
//   KairosChart.bar(target, { labels: ['Mon', 'Tue'], values: [3, 5], title: 'Visits', unit: '' })
//   KairosChart.line(target, { labels, series: [{ name: 'Visits', values: [...] }, ...] })
//   KairosChart.pie(target, { labels, values })
//
// `target` is an element or a selector. Each call draws into it and returns { update(data), destroy() }. Colours come
// from the theme the Makes pane hands the app (--k-accent, --k-success, --k-warn, --k-danger, --k-text, --k-text-dim),
// so a chart matches Night and Parchment; outside Kairos they fall back to the text colour.
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var PALETTE = ['var(--k-accent, currentColor)', 'var(--k-success, currentColor)', 'var(--k-warn, currentColor)',
    'var(--k-danger, currentColor)', 'var(--k-text-dim, currentColor)', 'var(--k-text, currentColor)'];
  var INK = 'var(--k-text, currentColor)', DIM = 'var(--k-text-dim, currentColor)', LINE = 'var(--k-border, currentColor)';

  function node(name, attrs, parent) {
    var el = document.createElementNS(NS, name);
    for (var key in attrs) if (attrs[key] !== undefined && attrs[key] !== null) el.setAttribute(key, String(attrs[key]));
    if (parent) parent.appendChild(el);
    return el;
  }
  function text(parent, value, attrs) { var el = node('text', attrs, parent); el.textContent = String(value); return el; }
  function tip(parent, value) { var el = node('title', {}, parent); el.textContent = String(value); }
  function host(target) {
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el || !el.appendChild) throw new Error('KairosChart: no element to draw in (' + target + ').');
    return el;
  }
  function numbers(list) { return (list || []).map(function (v) { var n = Number(v); return isFinite(n) ? n : 0; }); }
  function seriesOf(data) {
    if (Array.isArray(data.series) && data.series.length) return data.series.map(function (s, i) { return { name: s.name || ('Series ' + (i + 1)), values: numbers(s.values) }; });
    return [{ name: data.title || 'Values', values: numbers(data.values) }];
  }
  function nice(max) {
    if (max <= 0) return 1;
    var step = Math.pow(10, Math.floor(Math.log10(max)));
    var top = Math.ceil(max / step) * step;
    return top / step <= 2 ? Math.ceil(max / (step / 2)) * (step / 2) : top;
  }
  function format(value, unit) {
    var rounded = Math.abs(value) >= 1000 ? Math.round(value).toLocaleString() : Math.round(value * 100) / 100;
    return rounded + (unit || '');
  }

  function frame(el, data, height) {
    el.textContent = '';
    var width = 640;
    var svg = node('svg', { viewBox: '0 0 ' + width + ' ' + height, width: '100%', role: 'img', 'aria-label': data.title || 'Chart',
      style: 'display:block;max-width:100%;height:auto;font:12px system-ui, sans-serif;color:' + INK }, el);
    if (data.title) text(svg, data.title, { x: 0, y: 16, fill: INK, 'font-size': 14, 'font-weight': 600 });
    return { svg: svg, width: width, top: data.title ? 32 : 10 };
  }

  function axes(f, data, max, height) {
    var left = 44, bottom = height - 28, top = f.top;
    for (var i = 0; i <= 4; i++) {
      var y = bottom - (bottom - top) * i / 4;
      node('line', { x1: left, x2: f.width, y1: y, y2: y, stroke: LINE, 'stroke-opacity': i ? 0.35 : 0.8 }, f.svg);
      text(f.svg, format(max * i / 4, data.unit), { x: left - 6, y: y + 4, 'text-anchor': 'end', fill: DIM });
    }
    return { left: left, bottom: bottom, top: top };
  }

  function legend(f, series, y) {
    if (series.length < 2) return;
    var x = 44;
    series.forEach(function (s, i) {
      node('rect', { x: x, y: y - 9, width: 10, height: 10, rx: 2, fill: PALETTE[i % PALETTE.length] }, f.svg);
      x += 16 + text(f.svg, s.name, { x: x + 14, y: y, fill: DIM }).getComputedTextLength() + 18;
    });
  }

  function bar(el, data) {
    var series = seriesOf(data), labels = data.labels || [], height = data.height || 300;
    var f = frame(el, data, height + (series.length > 1 ? 20 : 0));
    var count = Math.max(labels.length, series[0].values.length);
    var max = nice(Math.max.apply(null, [0].concat.apply([], series.map(function (s) { return s.values; }))));
    var a = axes(f, data, max, height);
    var slot = (f.width - a.left) / Math.max(1, count), gap = slot * 0.2, each = (slot - gap) / series.length;
    for (var i = 0; i < count; i++) {
      series.forEach(function (s, k) {
        var value = s.values[i] || 0, h = (a.bottom - a.top) * Math.max(0, value) / max;
        var rect = node('rect', { x: a.left + i * slot + gap / 2 + k * each, y: a.bottom - h, width: Math.max(1, each - 2), height: h, rx: 3, fill: PALETTE[k % PALETTE.length] }, f.svg);
        tip(rect, (labels[i] !== undefined ? labels[i] + ': ' : '') + format(value, data.unit));
      });
      if (labels[i] !== undefined) text(f.svg, labels[i], { x: a.left + i * slot + slot / 2, y: a.bottom + 18, 'text-anchor': 'middle', fill: DIM });
    }
    legend(f, series, height + 14);
  }

  function line(el, data) {
    var series = seriesOf(data), labels = data.labels || [], height = data.height || 300;
    var f = frame(el, data, height + (series.length > 1 ? 20 : 0));
    var count = Math.max(labels.length, series[0].values.length);
    var max = nice(Math.max.apply(null, [0].concat.apply([], series.map(function (s) { return s.values; }))));
    var a = axes(f, data, max, height);
    var step = count > 1 ? (f.width - a.left - 12) / (count - 1) : 0;
    var x = function (i) { return a.left + 6 + i * step; };
    var y = function (v) { return a.bottom - (a.bottom - a.top) * Math.max(0, v) / max; };
    series.forEach(function (s, k) {
      var color = PALETTE[k % PALETTE.length];
      node('polyline', { points: s.values.map(function (v, i) { return x(i) + ',' + y(v); }).join(' '), fill: 'none', stroke: color, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, f.svg);
      s.values.forEach(function (v, i) { tip(node('circle', { cx: x(i), cy: y(v), r: 3.5, fill: color }, f.svg), (labels[i] !== undefined ? labels[i] + ': ' : '') + format(v, data.unit)); });
    });
    labels.forEach(function (label, i) { text(f.svg, label, { x: x(i), y: a.bottom + 18, 'text-anchor': 'middle', fill: DIM }); });
    legend(f, series, height + 14);
  }

  function pie(el, data) {
    var values = numbers(data.values).map(function (v) { return Math.max(0, v); }), labels = data.labels || [];
    var total = values.reduce(function (a, b) { return a + b; }, 0) || 1;
    var f = frame(el, data, data.height || 260);
    var r = Math.min(110, ((data.height || 260) - f.top - 10) / 2), cx = 20 + r, cy = f.top + r + 4, angle = -Math.PI / 2;
    values.forEach(function (value, i) {
      var sweep = value / total * Math.PI * 2, end = angle + sweep;
      var color = PALETTE[i % PALETTE.length];
      var shape = sweep >= Math.PI * 2 - 1e-6
        ? node('circle', { cx: cx, cy: cy, r: r, fill: color }, f.svg)
        : node('path', { d: 'M' + cx + ',' + cy + ' L' + (cx + r * Math.cos(angle)) + ',' + (cy + r * Math.sin(angle)) + ' A' + r + ',' + r + ' 0 ' + (sweep > Math.PI ? 1 : 0) + ' 1 ' + (cx + r * Math.cos(end)) + ',' + (cy + r * Math.sin(end)) + ' Z', fill: color }, f.svg);
      tip(shape, (labels[i] !== undefined ? labels[i] + ': ' : '') + format(value, data.unit) + ' (' + Math.round(value / total * 100) + '%)');
      node('rect', { x: cx + r + 30, y: f.top + 6 + i * 22, width: 12, height: 12, rx: 3, fill: color }, f.svg);
      text(f.svg, (labels[i] !== undefined ? labels[i] : 'Part ' + (i + 1)) + '  ' + Math.round(value / total * 100) + '%', { x: cx + r + 50, y: f.top + 16 + i * 22, fill: INK });
      angle = end;
    });
  }

  function make(draw) {
    return function (target, data) {
      var el = host(target), current = data || {};
      draw(el, current);
      return { update: function (next) { current = next || current; draw(el, current); }, destroy: function () { el.textContent = ''; } };
    };
  }
  window.KairosChart = { bar: make(bar), line: make(line), pie: make(pie), version: '1.0.0' };
})();
