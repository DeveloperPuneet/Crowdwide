// Banner decor: still artwork that hugs the edges of a profile banner, the way PFP decor frames an avatar.
// Every design is drawn in two side pieces (260 x 200 each) so it keeps its shape on any screen and the
// middle of the member's picture stays clear. Motion is small and slow (see the fx-* rules in chat-store.css);
// the classes go on groups that carry no transform attribute, so CSS can move them without displacing art.

let serial = 0;
let beat = 0;

// Wraps art in a moving group. d1-d6 stagger the timing so neighbours never move in step.
const fx = (kind, body, origin = '') => `<g class="fx fx-${kind} d${(beat = (beat + 1) % 6) + 1}${origin ? ` ${origin}` : ''}">${body}</g>`;
// A short streak of light that travels along a line.
const flow = (d, color, width = 2.2) => `<path class="fx fx-flow d${(beat = (beat + 1) % 6) + 1}" d="${d}" pathLength="100" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-dasharray="9 191" stroke-dashoffset="9"/>`;

const n = (value) => Math.round(value * 10) / 10;
const at = (x, y, angle, distance) => [n(x + Math.cos(angle * Math.PI / 180) * distance), n(y + Math.sin(angle * Math.PI / 180) * distance)];
const poly = (points, attrs) => `<path d="M${points.map((p) => p.join(' ')).join('L')}Z" ${attrs}/>`;
const line = (d, stroke, width = 1.5, extra = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
const dot = (x, y, r, fill, extra = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${extra}/>`;
// A light stroke with a soft halo underneath (cheaper and crisper than an SVG blur filter).
const glow = (d, color, width = 1.6) => line(d, color, width * 4, 'opacity=".22"') + line(d, color, width);
const spark = (x, y, r, fill) => `<path class="fx fx-twinkle d${(beat = (beat + 1) % 6) + 1}" d="M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z" fill="${fill}"/>`;
const grad = (id, stops, x2 = 1, y2 = 1) => `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map((c, i) => `<stop offset="${n(i / (stops.length - 1))}" stop-color="${c}"/>`).join('')}</linearGradient>`;

// ---------------------------------------------------------------- Titan Frame: armoured HUD plating
function titanFrame(id) {
  const steel = `fill="url(#${id}s)" stroke="#8fe9ff" stroke-width="1.2" stroke-linejoin="round"`;
  const bolt = (x, y) => poly([0, 60, 120, 180, 240, 300].map((a) => at(x, y, a, 4)), 'fill="#0b1220" stroke="#9fb4cc" stroke-width="1"');
  const vents = (x, y, count) => Array.from({ length: count }, (_, i) => poly([[x + i * 9, y], [x + 4 + i * 9, y], [x - 4 + i * 9, y + 12], [x - 8 + i * 9, y + 12]], 'fill="#37e0ff" opacity=".85"')).join('');
  const left = poly([[0, 0], [168, 0], [146, 16], [82, 16], [52, 44], [52, 96], [28, 120], [0, 120]], steel)
    + poly([[0, 8], [92, 8], [42, 58], [42, 90], [0, 132]], `fill="url(#${id}d)" opacity=".9"`)
    + glow('M168 5H144L132 14H78L48 44V94L20 122H0', '#37e0ff')
    + flow('M168 5H144L132 14H78L48 44V94L20 122H0', '#eaffff') + flow('M4 164L24 181H94L114 195H150', '#eaffff')
    + fx('blink', vents(102, 2, 4)) + bolt(14, 16) + bolt(36, 38) + bolt(14, 104)
    + poly([[0, 200], [0, 150], [22, 172], [96, 172], [116, 188], [162, 188], [176, 200]], steel)
    + glow('M4 164L24 181H94L114 195H150', '#37e0ff', 1.2)
    + line('M58 172V188M66 172V188M74 172V188', '#8fe9ff', 2);
  const core = [58, 46, 30].map((r, i) => `<circle cx="226" cy="176" r="${r}" fill="${i ? '#0a1424' : `url(#${id}s)`}" stroke="#8fe9ff" stroke-width="${i ? 1 : 1.4}"/>`).join('')
    + fx('spin', `<circle cx="226" cy="176" r="38" fill="none" stroke="#37e0ff" stroke-width="7" stroke-dasharray="22 7" opacity=".9"/>`, 'o-titan')
    + fx('spin-back', `<circle cx="226" cy="176" r="51" fill="none" stroke="#bdf6ff" stroke-width="2" stroke-dasharray="40 40" opacity=".8"/>`, 'o-titan')
    + fx('pulse', dot(226, 176, 18, `url(#${id}c)`)) + dot(226, 176, 7, '#eaffff');
  const right = poly([[260, 200], [112, 200], [134, 182], [164, 182], [170, 150], [210, 110], [260, 96]], steel) + core
    + glow('M118 196L136 188H158L176 146L212 116L260 102', '#ff5d7a', 1.2)
    + poly([[260, 0], [150, 0], [166, 14], [232, 14], [246, 30], [246, 70], [260, 82]], steel)
    + glow('M156 5L170 20H230L240 32V68L260 90', '#37e0ff')
    + flow('M156 5L170 20H230L240 32V68L260 90', '#eaffff') + flow('M260 102L212 116L176 146L158 188L118 196', '#ffd0d9')
    + fx('blink', vents(196, 1, 3)) + bolt(252, 14) + bolt(182, 190);
  return { defs: grad(`${id}s`, ['#4a5b78', '#161f33', '#2d3b57']) + grad(`${id}d`, ['#0c1426', '#1d2c4a']) + `<radialGradient id="${id}c"><stop stop-color="#fff"/><stop offset=".5" stop-color="#37e0ff"/><stop offset="1" stop-color="#1550a8"/></radialGradient>`, left, right };
}

// ---------------------------------------------------------------- Crystal Bastion: faceted gem clusters
function crystalBastion(id) {
  const crystal = (x, y, angle, length, width, tone) => {
    const base = [x, y];
    const l = at(...at(x, y, angle, length * .72), angle - 90, width / 2);
    const r = at(...at(x, y, angle, length * .72), angle + 90, width / 2);
    const bl = at(x, y, angle - 90, width / 2.6);
    const br = at(x, y, angle + 90, width / 2.6);
    const tip = at(x, y, angle, length);
    const ridge = at(x, y, angle, length * .66);
    return poly([bl, l, tip, ridge, base], `fill="url(#${id}${tone}a)"`)
      + poly([base, ridge, tip, r, br], `fill="url(#${id}${tone}b)"`)
      + line(`M${bl.join(' ')}L${l.join(' ')}L${tip.join(' ')}L${r.join(' ')}L${br.join(' ')}M${l.join(' ')}L${ridge.join(' ')}L${r.join(' ')}M${base.join(' ')}L${ridge.join(' ')}L${tip.join(' ')}`, '#f1eaff', .8, 'opacity=".75"');
  };
  const left = crystal(14, 214, -88, 150, 40, 'v') + crystal(30, 214, -62, 122, 34, 't') + crystal(0, 196, -40, 118, 28, 'v')
    + crystal(52, 214, -36, 96, 26, 'v') + crystal(62, 214, -78, 74, 24, 't') + crystal(70, 212, -12, 70, 20, 't')
    + fx('float', crystal(112, 180, -50, 24, 11, 'v')) + fx('float', crystal(34, 44, -64, 20, 10, 't'))
    + flow('M14 214L10 68', '#fff') + flow('M30 214L86 108', '#e8fdff') + spark(40, 112, 7, '#fff') + spark(96, 188, 5, '#e6d8ff')
    + spark(62, 62, 10, '#fff') + spark(128, 148, 6, '#c9f6ff');
  const right = crystal(248, -14, 108, 128, 36, 't') + crystal(270, 8, 138, 108, 30, 'v') + crystal(222, -12, 96, 72, 22, 'v')
    + crystal(272, 34, 165, 72, 20, 't') + crystal(268, 214, -112, 66, 24, 'v') + crystal(248, 214, -142, 40, 16, 't')
    + fx('float', crystal(146, 34, 122, 22, 10, 'v')) + flow('M248 -14L208 108', '#e8fdff') + spark(224, 62, 7, '#fff') + spark(180, 76, 9, '#fff') + spark(236, 130, 5, '#e6d8ff');
  const defs = grad(`${id}va`, ['#e9d8ff', '#9a5cff', '#3b1a8c']) + grad(`${id}vb`, ['#8d4dff', '#45209c', '#1c0f4d'])
    + grad(`${id}ta`, ['#d9fbff', '#3fd0e8', '#135a93']) + grad(`${id}tb`, ['#2aa9d6', '#14578f', '#0b2450']);
  return { defs, left, right };
}

// ---------------------------------------------------------------- Sakura Branch: ink branch and red moon
function sakuraBranch(id) {
  const petal = (x, y, angle, s) => `<path transform="translate(${x} ${y}) rotate(${angle}) scale(${s})" d="M0 0C-9 -6 -10 -18 -3 -20L0 -16L3 -20C10 -18 9 -6 0 0Z" fill="url(#${id}p)" stroke="#d94f84" stroke-width=".6"/>`;
  const bloom = (x, y, s, turn = 0) => [0, 72, 144, 216, 288].map((a) => petal(x, y, a + turn, s)).join('')
    + [20, 92, 164, 236, 308].map((a) => line(`M${x} ${y}L${at(x, y, a + turn, 7 * s).join(' ')}`, '#b8336a', .8) + dot(...at(x, y, a + turn, 8 * s), n(1.2 * s), '#ffd76a')).join('')
    + dot(x, y, n(2.6 * s), '#c2356d');
  const flower = (x, y, s, turn) => fx('sway', bloom(x, y, s, turn));
  const drift = (x, y, angle, s) => fx('fall', petal(x, y, angle, s));
  const bud = (x, y, r) => dot(x, y, r, '#ff8fb8', 'stroke="#b8336a" stroke-width="1"');
  const branch = (d, width) => line(d, '#1d0f14', width + 2) + line(d, '#5a3140', width) + line(d, '#9a6170', width / 4, 'opacity=".7"');
  const left = branch('M-8 26C32 30 58 18 92 34S142 56 184 44', 8) + branch('M44 26C58 52 56 78 78 98', 5) + branch('M112 42C126 26 138 14 162 12', 3.5)
    + branch('M-8 26C10 54 6 82 20 112', 4) + branch('M68 80C54 92 52 100 50 114', 2.5)
    + flower(34, 30, 1.15, 10) + flower(94, 36, .95, 40) + flower(188, 44, .75) + flower(78, 100, 1) + flower(162, 12, .65, 25) + flower(20, 112, .8, 50) + flower(50, 116, .55) + flower(132, 50, .55, 15)
    + bud(174, 24, 4) + bud(92, 80, 3.5) + bud(40, 92, 3) + bud(146, 62, 3)
    + drift(120, 108, 130, .8) + drift(58, 160, 60, .7) + drift(156, 146, 200, .55) + drift(28, 182, 300, .65) + drift(100, 30, 20, .7) + drift(160, 60, 170, .5);
  const right = fx('pulse', `<circle cx="222" cy="150" r="84" fill="#ff6a5c" opacity=".2"/>`) + `<circle cx="222" cy="150" r="76" fill="url(#${id}m)"/>`
    + flow('M262 66C206 48 140 90 142 150C143 190 172 218 204 224', '#fff', 3)
    + line('M262 66C206 48 140 90 142 150C143 190 172 218 204 224', '#ffd6c4', 3, 'opacity=".55"')
    + line('M254 80C210 70 162 102 160 146', '#ffd6c4', 1.2, 'opacity=".7"')
    + line('M150 172H260M164 184H260M184 194H260', '#3a0d1f', 3, 'opacity=".55"')
    + branch('M268 190C236 176 226 154 196 150', 4) + flower(196, 150, .9, 30) + flower(236, 172, .7) + bud(214, 138, 3.5)
    + drift(150, 74, 40, .7) + drift(196, 42, 250, .55) + drift(128, 164, 120, .6);
  const defs = grad(`${id}p`, ['#fff0f6', '#ff9cc0'], 0, 1) + grad(`${id}m`, ['#ff8a63', '#d5304f', '#6f1238'], 0, 1);
  return { defs, left, right };
}

// ---------------------------------------------------------------- Phoenix Plume: wing fan and tail feathers
function phoenixPlume(id) {
  const feather = (x, y, angle, length, width, tone) => `<g transform="translate(${x} ${y}) rotate(${angle})">`
    + `<path d="M0 0C${n(length * .25)} ${-width} ${n(length * .7)} ${-width * .9} ${length} ${n(-width * .12)}C${n(length * .78)} ${n(width * .1)} ${n(length * .82)} ${n(width * .45)} ${n(length * .66)} ${n(width * .5)}C${n(length * .45)} ${n(width * .72)} ${n(length * .2)} ${n(width * .5)} 0 0Z" fill="url(#${id}${tone})" stroke="#ffe3a0" stroke-width=".8" stroke-opacity=".8"/>`
    + line(`M4 0Q${n(length * .5)} ${n(-width * .3)} ${n(length * .94)} ${n(-width * .12)}`, '#fff1c4', 1)
    + [.3, .48, .66].map((t) => line(`M${n(length * t)} ${n(-width * .2)}l${n(length * .12)} ${n(-width * .42)}M${n(length * t)} ${n(-width * .16)}l${n(length * .1)} ${n(width * .46)}`, '#ffd27a', .6, 'opacity=".6"')).join('')
    + '</g>';
  const back = [[-86, 162], [-70, 180], [-54, 172], [-38, 156], [-22, 140], [-6, 122]].map(([a, len]) => feather(-6, 206, a, len, 25, 'r')).join('');
  const front = [[-80, 108], [-61, 116], [-42, 106], [-23, 90]].map(([a, len]) => feather(-4, 206, a, len, 21, 'o')).join('');
  const down = [[-72, 58], [-48, 64], [-24, 52]].map(([a, len]) => feather(0, 204, a, len, 15, 'y')).join('');
  const plume = (d, ex, ey, angle, s) => fx('sway-slow', glow(d, '#ff8a3d', 2) + line(d, '#ffd27a', .9) + flow(d, '#fff3b0', 2.6)
    + `<g transform="translate(${ex} ${ey}) rotate(${angle}) scale(${s})"><path d="M-30 0C-12 -20 18 -20 30 0C18 20 -12 20 -30 0Z" fill="url(#${id}r)" stroke="#ffe3a0"/><ellipse cx="4" rx="15" ry="10" fill="url(#${id}y)"/><ellipse cx="8" rx="7" ry="5.5" fill="#1b7fa0"/><circle cx="10" r="2.6" fill="#0d1030"/></g>`, 'o-top-right');
  const ember = (x, y, r) => fx('rise', dot(x, y, r * 2.6, '#ff8a3d', 'opacity=".22"') + dot(x, y, r, '#ffd27a'));
  const left = fx('fan', back, 'o-wing') + fx('fan-back', front, 'o-wing') + fx('fan', down, 'o-wing') + ember(60, 70, 1.6) + ember(128, 132, 1.8) + ember(150, 58, 2.5) + ember(186, 118, 2) + ember(92, 22, 1.8) + ember(206, 168, 1.6);
  const right = plume('M272 -6C232 22 196 14 168 46', 156, 58, 134, .9)
    + plume('M274 10C250 54 214 60 210 102', 206, 120, 104, .75)
    + plume('M268 -10C214 -4 170 4 120 16', 102, 21, 168, .6)
    + ember(132, 80, 2.2) + ember(236, 162, 2.8) + ember(184, 140, 1.5) + ember(250, 120, 1.8) + ember(92, 46, 1.4);
  const defs = grad(`${id}r`, ['#4a0c2e', '#c0223f', '#ff6a2b'], 1, 0) + grad(`${id}o`, ['#8f1530', '#ff5a24', '#ffb03a'], 1, 0) + grad(`${id}y`, ['#e8501c', '#ffa32c', '#fff0a8'], 1, 0);
  return { defs, left, right };
}

// ---------------------------------------------------------------- Astral Voyager: ringed giant and star chart
function astralVoyager(id) {
  const stars = (list) => list.map(([x, y, r]) => spark(x, y, r, '#fff')).join('');
  const node = (x, y) => fx('pulse', dot(x, y, 7, '#8fb4ff', 'opacity=".25"') + dot(x, y, 2.8, '#f2f6ff'));
  const left = line('M18 34L58 58L50 102L96 122L132 96M58 58L112 34', '#9cc0ff', 1, 'opacity=".75"')
    + flow('M18 34L58 58L50 102L96 122L132 96', '#fff', 2) + flow('M-20 206C30 120 110 148 190 208', '#e9dcff', 2.6)
    + [[18, 34], [58, 58], [50, 102], [96, 122], [132, 96], [112, 34]].map((p) => node(...p)).join('')
    + line('M-20 206C30 120 110 148 190 208', '#b79bff', 1.2, 'stroke-dasharray="2 7"')
    + `<g class="fx fx-hover d2"><g transform="translate(66 152) rotate(52)"><path d="M0 -22C11 -13 12 4 8 15H-8C-12 4 -11 -13 0 -22Z" fill="url(#${id}h)" stroke="#dfe8ff" stroke-width=".8"/><path d="M-8 6L-17 21L-7 17ZM8 6L17 21L7 17Z" fill="#ff5f8d"/><circle cy="-6" r="4.6" fill="#48d7ff" stroke="#14204a" stroke-width="1.4"/><path d="M-5 16Q0 42 5 16Z" fill="#ffb13d"/><path d="M-2.5 16Q0 30 2.5 16Z" fill="#fff3b0"/></g></g>`
    + stars([[166, 30, 7], [30, 76, 4], [148, 148, 5], [88, 12, 3.5]]);
  const right = `<g transform="translate(206 142) rotate(-18)">`
    + `<path d="M-104 0A104 28 0 0 1 104 0" fill="none" stroke="url(#${id}r)" stroke-width="11" opacity=".75"/>`
    + `<circle r="62" fill="url(#${id}g)"/>`
    + `<g clip-path="url(#${id}k)">${line('M-62 -26Q0 -6 62 -30M-64 -4Q0 20 64 -8M-60 24Q0 46 60 18', '#ffd9a8', 6, 'opacity=".33"')}<circle cx="22" cy="20" r="62" fill="#14093a" opacity=".35"/></g>`
    + `<path d="M-104 0A104 28 0 0 0 104 0" fill="none" stroke="url(#${id}r)" stroke-width="11"/>`
    + line('M-116 0A116 34 0 0 0 116 0', '#cfe0ff', 1.2) + flow('M-116 0A116 34 0 0 0 116 0', '#fff', 3) + flow('M-104 0A104 28 0 0 0 104 0', '#fff', 2)
    + '</g>'
    + fx('float', dot(118, 44, 15, `url(#${id}h)`) + dot(113, 40, 3.4, '#8f9ac4') + dot(124, 50, 2.2, '#8f9ac4'))
    + stars([[200, 32, 6], [244, 66, 4], [96, 110, 3.5], [160, 14, 3]]);
  const defs = grad(`${id}g`, ['#ffd3a1', '#d9609b', '#4c2794'], 0, 1) + grad(`${id}r`, ['#7ee8ff', '#f4f0ff', '#c58bff'], 1, 0) + grad(`${id}h`, ['#ffffff', '#8d9bd6']) + `<clipPath id="${id}k"><circle r="62"/></clipPath>`;
  return { defs, left, right };
}

// ---------------------------------------------------------------- Neon District: night skyline and retro sun
function neonDistrict(id) {
  const tower = (x, top, w, edge, every) => {
    let out = `<rect x="${x}" y="${top}" width="${w}" height="${200 - top}" fill="url(#${id}b)"/>` + glow(`M${x} 200V${top}H${x + w}V200`, edge, 1);
    let lamps = '';
    for (let row = 0; top + 10 + row * 11 < 192; row += 1) {
      for (let col = 0; x + 7 + col * 10 < x + w - 5; col += 1) {
        if ((row * 3 + col * 5 + x) % every === 0) { const lamp = `<rect x="${x + 6 + col * 10}" y="${top + 9 + row * 11}" width="4" height="5" fill="${(row + col) % 3 ? '#ffd76a' : '#7ff6ff'}"/>`; if ((row + col) % 4 === 1) lamps += lamp; else out += lamp; }
      }
    }
    return out + fx('flicker', lamps);
  };
  const left = tower(0, 66, 36, '#ff4fd8', 3) + tower(40, 118, 32, '#37e0ff', 4) + tower(76, 142, 40, '#ff4fd8', 3) + tower(120, 170, 30, '#37e0ff', 2)
    + line('M18 66V34M10 44H26', '#ff9be8', 1.6) + dot(18, 32, 3, '#fff') + poly([[40, 118], [56, 100], [72, 118]], `fill="url(#${id}b)" stroke="#37e0ff"`)
    + fx('neon', `<rect x="82" y="100" width="16" height="42" rx="3" fill="#160b33" stroke="#ff4fd8" stroke-width="1.6"/>` + line('M86 108H94M90 108V118M86 125H94M86 133L90 128L94 133', '#7ff6ff', 1.6))
    + flow('M0 66H36V200', '#fff', 1.8) + flow('M40 200V118H72V200', '#fff', 1.8);
  const slit = (y, h) => `<rect x="160" y="${y}" width="120" height="${h}" fill="black"/>`;
  const right = `<mask id="${id}m" maskUnits="userSpaceOnUse" x="0" y="0" width="260" height="200"><rect width="260" height="200" fill="white"/>${slit(64, 2.5)}${slit(75, 3.5)}${slit(87, 5)}${slit(101, 6)}</mask>`
    + fx('pulse', `<circle cx="214" cy="62" r="54" fill="#ff6a8a" opacity=".2"/>`) + `<circle cx="214" cy="62" r="46" fill="url(#${id}s)" mask="url(#${id}m)"/>`
    + tower(226, 94, 34, '#37e0ff', 3) + tower(188, 140, 34, '#ff4fd8', 4) + tower(150, 164, 34, '#37e0ff', 3) + tower(114, 182, 32, '#ff4fd8', 2)
    + fx('drive', glow('M42 36H104', '#37e0ff', 1.2) + glow('M70 46H118', '#ff4fd8', 1)
    + poly([[108, 36], [124, 30], [142, 34], [148, 41], [112, 43]], 'fill="#1d1442" stroke="#b8f6ff" stroke-width="1"') + dot(146, 40, 2.6, '#fff3b0'))
    + spark(150, 80, 4, '#fff') + spark(128, 12, 3, '#fff');
  return { defs: grad(`${id}b`, ['#2b1760', '#0c0722'], 0, 1) + grad(`${id}s`, ['#ffe27a', '#ff6a8a', '#a12ec9'], 0, 1), left, right };
}

// ---------------------------------------------------------------- Royal Deco: gilded art-deco corners
function royalDeco(id) {
  const gold = `url(#${id}g)`;
  const diamond = (x, y, w, h, fill = gold) => poly([[x, y - h], [x + w, y], [x, y + h], [x - w, y]], `fill="${fill}" stroke="#fff3c4" stroke-width=".9"`);
  const rays = Array.from({ length: 9 }, (_, i) => {
    const a = -90 + i * 11.25;
    return poly([[0, 200], at(0, 200, a - 3.4, i % 2 ? 92 : 118), at(0, 200, a, i % 2 ? 100 : 128), at(0, 200, a + 3.4, i % 2 ? 92 : 118)], `fill="${gold}" opacity="${i % 2 ? '.8' : '1'}"`);
  }).join('');
  const arc = (r, width) => line(`M0 ${200 - r}A${r} ${r} 0 0 1 ${r} 200`, gold, width);
  const left = fx('shine', rays) + flow(`M0 62A138 138 0 0 1 138 200`, '#fffdf0', 3) + flow('M6 94V6H176', '#fffdf0') + spark(80, 108, 7, '#fff3c4') + spark(140, 40, 4.5, '#fff3c4') + `<path d="M0 154A46 46 0 0 1 46 200H0Z" fill="#171027" stroke="${gold}" stroke-width="4"/>` + arc(30, 1.5) + arc(138, 3) + arc(146, 1)
    + line('M6 94V6H112M16 76V16H94M26 60V26H76', gold, 2.4) + line('M112 6H176', gold, 1)
    + diamond(26, 26, 8, 8) + diamond(182, 6, 5, 5) + diamond(6, 100, 4, 6) + diamond(172, 188, 5, 8);
  const drop = (x, len, s) => fx('swing', line(`M${x} 0V${len}`, gold, 1.2) + diamond(x, len + 9 * s, 6 * s, 10 * s) + dot(x, len * .5, 2.4 * s, '#fff0bd') + dot(x, len + 23 * s, 2.6 * s, gold), 'o-top');
  const right = line('M260 8H116M260 17H148', gold, 2.4) + flow('M260 8H116', '#fffdf0') + flow('M254 200V142H234V166H212V184H184V194H132', '#fffdf0') + drop(236, 86, 1.25) + drop(212, 56, 1) + drop(188, 36, .85) + drop(164, 24, .65)
    + line('M254 200V142H234V166H212V184H184V194H132', gold, 2.6) + line('M244 200V154M224 200V176M200 200V190', gold, 1.2)
    + diamond(254, 130, 6, 10) + diamond(124, 194, 6, 6) + spark(132, 46, 6, '#fff3c4') + spark(232, 122, 5, '#fff3c4');
  const crest = poly([[6, 8], [28, 26], [44, 4], [50, 2], [56, 4], [72, 26], [94, 8], [84, 40], [16, 40]], `fill="${gold}" stroke="#fff3c4" stroke-width="1"`)
    + diamond(50, 27, 6, 9, '#c2245a') + dot(6, 7, 3.4, '#fff0bd') + dot(94, 7, 3.4, '#fff0bd') + dot(50, 3, 3.4, '#fff0bd') + line('M20 46H80M32 52H68', gold, 2);
  return { defs: `<linearGradient id="${id}g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="260" y2="200"><stop stop-color="#fff0b0"/><stop offset=".35" stop-color="#e2ab3c"/><stop offset=".6" stop-color="#ffe59a"/><stop offset="1" stop-color="#b27a1e"/></linearGradient>`, left, right, crest };
}

// ---------------------------------------------------------------- Arcane Sigil: rune circle and floating stones
function arcaneSigil(id) {
  const ring = (r, width, extra = '') => `<circle cx="8" cy="100" r="${r}" fill="none" stroke="#67f5d0" stroke-width="${width}" ${extra}/>`;
  const rune = (x, y, turn, kind, color = '#d9fff4') => `<path transform="translate(${x} ${y}) rotate(${turn})" d="${['M-3 6V-6L4 -2L-3 2', 'M0 6V-6M-4 -3L4 3', 'M-4 6L0 -6L4 6M-2 1H2', 'M-3 -6L3 0L-3 6M3 -6V6', 'M0 6V-6M0 -1L5 -6M0 -1L-5 -6'][kind]}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round"/>`;
  const tri = (turn) => poly([0, 120, 240].map((a) => at(8, 100, a + turn, 56)), 'fill="none" stroke="#b58cff" stroke-width="1.6"');
  const runes = Array.from({ length: 18 }, (_, i) => { const a = i * 20; return rune(...at(8, 100, a, 79), a + 90, i % 5); }).join('');
  const left = `<circle cx="8" cy="100" r="92" fill="url(#${id}a)"/>` + ring(92, 7, 'opacity=".2"') + ring(92, 1.8) + ring(86, .8, 'stroke-dasharray="3 5"') + ring(70, 1.4) + ring(56, .8) + fx('spin-slow', runes, 'o-sigil')
    + fx('spin-back', tri(0) + tri(60), 'o-sigil') + ring(28, 1.4) + fx('pulse', dot(8, 100, 17, `url(#${id}o)`))
    + [30, 90, 330, 270].map((a) => dot(...at(8, 100, a, 92), 4, '#eafff9', 'stroke="#67f5d0" stroke-width="2"')).join('')
    + spark(128, 40, 6, '#d9fff4') + spark(140, 156, 4.5, '#d9c4ff');
  const stone = (x, y, w, h, turn, kind) => fx('hover', `<g transform="translate(${x} ${y}) rotate(${turn})">`
    + poly([[-w, -h * .55], [-w * .3, -h], [w * .8, -h * .7], [w, h * .3], [w * .25, h], [-w * .75, h * .65]], `fill="url(#${id}s)" stroke="#b58cff" stroke-width="1.3"`)
    + line(`M${-w * .3} ${-h}L${-w * .1} ${-h * .55}L${-w} ${-h * .55}M${w * .25} ${h}L${w * .5} ${h * .35}L${w} ${h * .3}`, '#8a74d8', .8)
    + `<g transform="scale(${n(w / 11)})">${rune(0, 0, 0, kind, '#67f5d0')}</g></g>`);
  const wisp = (d) => glow(d, '#8f6bff', 1.3) + flow(d, '#f0e8ff', 2.4);
  const right = wisp('M272 176C220 192 226 120 190 126S158 168 122 158') + wisp('M270 24C236 8 222 58 188 46')
    + stone(216, 82, 25, 36, 9, 2) + stone(168, 34, 14, 19, -16, 4) + stone(234, 164, 17, 22, -10, 0) + stone(146, 182, 9, 12, 20, 3)
    + dot(180, 100, 2.6, '#67f5d0') + dot(248, 34, 2.2, '#d9c4ff') + dot(122, 158, 3.6, '#eafff9') + spark(126, 78, 5, '#d9fff4');
  const defs = `<radialGradient id="${id}a"><stop offset=".45" stop-color="#2a1a66" stop-opacity=".75"/><stop offset="1" stop-color="#140c36" stop-opacity=".35"/></radialGradient><radialGradient id="${id}o"><stop stop-color="#fff"/><stop offset=".45" stop-color="#67f5d0"/><stop offset="1" stop-color="#4b2fb0"/></radialGradient>` + grad(`${id}s`, ['#4b3f7a', '#181130']);
  return { defs, left, right };
}

const DESIGNS = {
  'titan-frame': titanFrame,
  'crystal-bastion': crystalBastion,
  'sakura-branch': sakuraBranch,
  'phoenix-plume': phoenixPlume,
  'astral-voyager': astralVoyager,
  'neon-district': neonDistrict,
  'royal-deco': royalDeco,
  'arcane-sigil': arcaneSigil
};

// Returns the decor markup for a catalogue effect, or '' for anything unknown.
function bannerDecor(effect) {
  const design = Object.prototype.hasOwnProperty.call(DESIGNS, effect) ? DESIGNS[effect] : null;
  if (!design) return '';
  const id = `cwbd${serial = (serial + 1) % 1e6}`;
  const { defs, left, right, crest } = design(id);
  const piece = (cls, box, align, body) => `<svg class="bd-piece ${cls}" viewBox="${box}" preserveAspectRatio="${align}" focusable="false">${body}</svg>`;
  return `<div class="banner-decor banner-decor-${effect}" aria-hidden="true">`
    + piece('bd-left', '0 0 260 200', 'xMinYMid meet', `<defs>${defs}</defs>${left}`)
    + piece('bd-right', '0 0 260 200', 'xMaxYMid meet', right)
    + (crest ? piece('bd-crest', '0 0 100 56', 'xMidYMin meet', crest) : '')
    + '</div>';
}

module.exports = { bannerDecor, DESIGNS };
