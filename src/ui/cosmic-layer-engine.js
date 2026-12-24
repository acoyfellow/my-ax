// Built-in Cosmic look for chats without their own program: 10 border shapes with motion, texture and rhythm,
// plus 20 fills, chosen by the chat's feelings and its own seed. Tuned in Cosmic Layer Lab 2.
// Driven by cosmic-default-layer.ts.
const FEELINGS = ["urgency", "focus", "play", "confidence", "warmth", "energy", "tension", "wonder"];
const SLOTS = ["shape", "motion", "texture", "rhythm"];
// Each part and the feelings that pull it in, in FEELINGS order.
const PARTS = {
  shape: { thread: [-.4,.5,-.8,.3,.1,-.9,-.3,-.1], comet: [.6,.3,-.1,.6,-.1,.8,0,.1], beads: [-.3,-.2,.8,.2,.6,.2,-.6,0], wave: [-.4,-.2,.3,-.2,.6,-.1,-.3,.6], braid: [-.1,.8,.1,.2,.2,.1,.1,.7], dashes: [.4,.7,-.3,.5,-.7,.1,.1,-.5], rays: [.6,-.4,.4,.5,.1,.9,.4,.3], arcs: [-.1,.6,-.2,-.1,-.2,-.2,.1,.2], petals: [-.7,-.5,.6,.1,.9,.1,-.6,.4], ladder: [.1,.9,-.1,.6,-.6,-.2,.2,-.2] },
  motion: { orbit: [.1,.4,-.2,.6,0,.1,-.1,0], counter: [0,.2,-.1,-.6,-.3,0,.4,.2], sway: [-.7,-.3,.3,-.1,.8,-.6,-.5,0], split: [.5,.2,.1,.3,-.1,.6,.3,.3], inchworm: [-.1,-.1,.9,-.3,.3,.1,-.1,0], slant: [.8,.1,-.2,.4,-.5,.6,.5,-.2], swirl: [-.2,-.1,.3,-.4,.1,.1,.1,.9], bloom: [-.1,-.4,.4,.5,.7,.7,-.4,.5], step: [.2,.8,-.1,.4,-.6,-.2,.1,-.5], stretch: [.1,-.2,.2,-.7,-.1,-.1,.7,.2] },
  texture: { clean: [.1,.5,-.3,.8,-.2,-.2,-.6,-.6], smoke: [-.4,-.1,-.3,-.7,.1,-.7,.2,.6], grain: [.2,.3,-.4,-.4,-.4,-.2,.6,-.3], liquid: [-.4,-.1,.5,-.1,.4,.1,-.4,.8], fire: [.9,-.2,.2,.4,.3,.9,.6,.1], weave: [-.2,.8,-.1,.3,.2,-.3,-.2,-.1], glass: [-.4,.4,.1,.7,-.1,-.1,-.6,.5], halftone: [0,.1,.9,.2,0,.4,-.2,.1], etched: [.3,.8,-.5,.3,-.7,0,.3,-.3], frost: [-.2,.2,-.2,-.3,-.9,-.5,.4,.5] },
  rhythm: { steady: [-.2,.7,-.5,.7,-.1,-.4,-.3,-.4], breath: [-.7,-.1,-.2,.1,.6,-.8,-.5,.1], swell: [.3,-.2,.1,.4,.3,.6,.1,.3], skip: [.4,-.3,.8,-.1,.2,.6,.1,0], relay: [.2,.5,.1,.3,-.1,.3,-.1,.1], chase: [.8,.1,.3,.2,-.4,.8,.5,-.1], tide: [-.6,-.2,-.1,-.1,.4,-.5,-.3,.5], twinkle: [-.2,-.4,.7,-.1,.5,.3,-.4,.9], wander: [-.3,-.2,.1,-.8,0,-.4,.3,.4], answer: [0,.1,.4,-.2,.6,0,0,.1] },
};
// What fills the box, in families. Same feelings order.
const FILLS = {
  solid: [-.2,.4,-.5,.8,.1,-.5,-.5,-.5], duotone: [.1,.1,.1,.7,.2,.2,-.1,-.2], sweep: [.2,.2,-.2,.5,.1,.3,-.2,0], glow: [-.4,-.2,.1,.1,.9,-.1,-.5,.2], aurora: [-.3,-.2,.1,-.2,.3,.1,-.2,.9], horizon: [-.7,-.1,-.3,.3,.6,-.7,-.5,.2],
  raindrops: [-.4,-.1,.2,-.6,.2,-.5,.2,.5], caustics: [-.2,-.1,.4,.1,.3,.4,-.4,.8], waves: [-.1,-.3,.5,.3,.5,.5,-.3,.3], currents: [.4,.3,-.1,-.3,-.3,.3,.7,.4],
  dots: [-.2,-.1,.8,.3,.3,.1,-.4,-.1], stripes: [.8,.2,.1,.4,-.4,.6,.4,-.4], checks: [.3,.4,.6,.5,-.3,.3,0,-.4], hexagons: [.1,.9,.1,.4,-.4,.1,0,.2], scales: [-.4,-.2,.5,.1,.6,-.1,-.2,.4], plaid: [-.3,.5,.1,.3,.6,-.4,-.3,-.4], contours: [-.1,.7,-.2,-.4,-.2,-.2,.4,.7], terrazzo: [-.3,-.4,.9,.2,.5,.3,-.3,.1], stars: [-.5,-.2,.2,-.2,.1,-.6,-.2,.9], triangles: [.5,.6,.2,.3,-.5,.4,.4,.1],
};
const FILL_NAMES = Object.keys(FILLS);
const FILL_GROUPS = [["Solids and gradients", 0, 6], ["Water", 6, 10], ["Patterns", 10, 20]];
// Average and spread of Clef's real scores, so an ordinary message does not always pick the same parts.
const USUAL = [0.35, 0.49, 0.12, 0.76, 0.23, 0.36, 0.39, 0.21], SWING = [0.39, 0.39, 0.3, 0.34, 0.36, 0.38, 0.44, 0.3];
const PULL = Object.fromEntries(SLOTS.map((s) => [s, Object.values(PARTS[s]).map((v) => { const size = Math.hypot(...v); return v.map((x) => (x / size) * .9); })]));
const FILL_PULL = Object.values(FILLS).map((v) => { const size = Math.hypot(...v); return v.map((x) => (x / size) * .9); });
const NAMES = Object.fromEntries(SLOTS.map((s) => [s, Object.keys(PARTS[s])]));
const INKS = [[200,90,23],[246,130,31],[212,154,41],[226,215,195],[110,127,71],[138,132,124]];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const hash = (a, b) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
const ease = (x) => x * x * (3 - 2 * x);

const NOISE = `float h1(float n){ return fract(sin(n * 91.345) * 4375.85); }
float h2(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 61.7); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h2(i), h2(i + vec2(1., 0.)), f.x), mix(h2(i + vec2(0., 1.)), h2(i + 1.), f.x), f.y); }
float fbm(vec2 p){ return .55 * vn(p) + .3 * vn(p * 2.1 + 7.3) + .15 * vn(p * 4.3 + 19.1); }
float ln(float d, float w, float s){ float a = abs(d); return 1. - smoothstep(w * .5 - .6 - s, w * .5 + .6 + s, a); }
float is(float a, float b){ return step(abs(a - b), .5); }
`;
const VERT = "attribute vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }";
const FRAG = `precision highp float;
uniform vec2 view; uniform float dpr, rad, light, bright, thick, reach, turb, spread; uniform vec4 box;
uniform vec4 now0, was0, now1, was1; uniform vec4 fades; uniform vec4 count; uniform vec3 ph0, ph1; uniform vec3 inkA, inkB, inkC, inkD; uniform vec3 sig; uniform float edgeOn;
const float PI = 3.14159265, TAU = 6.2831853;
float P;
${NOISE}// where on the border: x = 0..1 clockwise from the top left, y = distance out from it
vec2 border(vec2 q){
  vec2 i = box.zw * .5 - rad, c = clamp(q, -i, i), v = q - c; float sw = 2. * i.x, sh = 2. * i.y, k = PI * rad * .5; P = 2. * sw + 2. * sh + 4. * k;
  float d = length(v) - rad, s; bool ox = abs(v.x) > 0., oy = abs(v.y) > 0.;
  if (!ox && !oy) { vec2 m = i - abs(q); d = -rad - min(m.x, m.y); if (m.y < m.x) { oy = true; v.y = q.y; } else { ox = true; v.x = q.x; } }
  if (ox && oy) { float a = atan(v.y, v.x); if (v.x > 0.) s = v.y < 0. ? sw + rad * (a + PI * .5) : sw + k + sh + rad * a; else s = v.y > 0. ? 2. * sw + 2. * k + sh + rad * (a - PI * .5) : 2. * sw + 2. * sh + 3. * k + rad * (a + PI); }
  else if (oy) s = v.y < 0. ? q.x + i.x : sw + 2. * k + sh + i.x - q.x;
  else s = v.x > 0. ? sw + k + q.y + i.y : 2. * sw + 3. * k + sh + i.y - q.y;
  return vec2(s / P, d);
}
// r = shape, motion, texture, rhythm. ph = motion, rhythm and texture clocks. Returns light and colour position.
vec2 voice(vec4 r, float n, vec3 ph, float u, float d, vec2 p){
  float m = r.y, x = u, a = 1., f = ph.x, t = ph.z, tx = r.z, soft = 0., halo = .16;
  if (is(tx, 3.) > .5) { d += (fbm(p * .045 + vec2(t * .35, -t * .22)) - .5) * (9. + 8. * turb); x += (vn(p * .03 + t * .2) - .5) * .02; }
  if (is(tx, 1.) > .5) { d += (fbm(p * .05 + vec2(0., t * .4)) - .5) * 10.; soft = 3.2; halo = .5; }
  if (is(tx, 4.) > .5) { d -= max(0., d) * .45 * vn(vec2(p.x + p.y * .3, p.y) * .11 + vec2(0., t * 1.6)); soft = 1.2; halo = .55; }
  if (m < .5) x -= f;
  else if (m < 1.5) x += f;
  else if (m < 2.5) x += .11 * sin(TAU * f);
  else if (m < 3.5) x = 2. * abs(fract(u + .35) - .5) - f;
  else if (m < 4.5) x -= f + .13 * sin(TAU * f) + .05 * sin(TAU * u) * cos(TAU * f);
  else if (m < 5.5) x += d * .009 - f * 1.3;
  else if (m < 6.5) x += .055 * sin(TAU * (2. * u + f)) + .03 * sin(TAU * (3. * u - f * 1.6)) - f * .4;
  else if (m < 7.5) { float q = fract(f * 1.1); d -= reach * 1.1 * q; a = .5 - .5 * cos(TAU * q); a = a * (2. - a) * 1.15; x += floor(f * 1.1) * .137; }
  else if (m < 8.5) { float q = f * 6.; x -= (floor(q) + smoothstep(.55, 1., fract(q))) / 12.; }
  else x += .13 * sin(TAU * f) * sin(TAU * u) + .05 * sin(TAU * f * 1.7);
  float s = r.x, w = thick, v = 0., al, c, A = reach * .42;
  if (s < .5) v = ln(d, w, soft) * (.62 + .38 * cos(TAU * x)) + halo * exp(-abs(d) / (4. + soft));
  else if (s < 1.5) { c = fract(-x); float hd = smoothstep(0., 3. / P, c), tl = exp(-c * 6.5); v = hd * tl * (ln(d, w * (1.7 - c), soft) + halo * 1.6 * exp(-abs(d) / (5. + soft))) * 1.35; }
  else if (s < 2.5) { al = (fract(x * n) - .5) * P / n; float rr = w * 1.15; v = 1. - smoothstep(rr - .7 - soft, rr + .7 + soft, length(vec2(al, d))); v += halo * exp(-length(vec2(al, d)) / 6.); }
  else if (s < 3.5) { c = d - A * sin(TAU * n * x); v = ln(c * .82, w, soft) + halo * exp(-abs(c) / 4.); }
  else if (s < 4.5) { c = A * .85 * sin(TAU * floor(n * .5) * x); v = max(ln((d - c) * .85, w * .8, soft), .7 * ln((d + c) * .85, w * .8, soft)) + halo * exp(-abs(abs(d) - abs(c)) / 4.); }
  else if (s < 5.5) { al = abs(fract(x * n) - .5) * P / n; v = ln(d, w * 1.25, soft) * (1. - smoothstep(P / n * .24 - .8, P / n * .24 + .8 + soft, al)); v += halo * .6 * exp(-abs(d) / 4.); }
  else if (s < 6.5) { c = fract(x * n * 1.5 - mod(n, 2.) * .5 * x) - .5; float id = floor(x * n * 1.5 - mod(n, 2.) * .5 * x), len = reach * (.55 + .45 * sin(id * 2.4 + ph.y * 2.)); al = abs(c) * P / (n * 1.5); v = (1. - smoothstep(0., 1., d / max(len, 1.))) * smoothstep(-2., 0., d) * (1. - smoothstep(w * .4, w * .4 + 1.2 + soft, al + max(d, 0.) * .06)); v += .5 * ln(d, 1.3, soft); }
  else if (s < 7.5) { c = abs(fract(x * 3.) - .5) * 2.; v = ln(d, w * 1.2, soft) * (1. - smoothstep(.35, .62, c)); v = max(v, .6 * ln(d - 5., w * .7, soft) * smoothstep(.55, .8, c)); v += halo * (1. - c) * exp(-abs(d) / 4.); }
  else if (s < 8.5) { c = d - A * 1.7 * abs(sin(PI * n * x)); v = ln(c * .8, w, soft) + .16 * step(0., d) * smoothstep(1., -1., c) + halo * exp(-abs(c) / 4.); }
  else { al = abs(fract(x * n * 2.) - .5) * P / (n * 2.); float g = 3.2 + A * .35; v = max(max(ln(d - g, w * .6, soft), ln(d + g * .5, w * .6, soft)), (1. - smoothstep(w * .3, w * .3 + 1. + soft, al)) * smoothstep(-g * .5 - .5, -g * .5, d) * smoothstep(g + .5, g, d)); }
  v *= a;
  if (is(tx, 1.) > .5) v *= .25 + 1.25 * fbm(p * .06 + vec2(t * .3, t * .55));
  else if (is(tx, 2.) > .5) v *= .25 + 1.1 * smoothstep(.3, .75, h2(floor(p * 1.1) + 3.));
  else if (is(tx, 4.) > .5) v *= .4 + 1.3 * smoothstep(.25, .8, fbm(p * .1 + vec2(sin(t) * .3, t * 1.3)));
  else if (is(tx, 5.) > .5) v *= .3 + .85 * smoothstep(-.2, .5, sin((p.x + p.y) * 1.25) * sin((p.x - p.y) * 1.25) + .25);
  else if (is(tx, 6.) > .5) { float e = clamp(v, 0., 1.); v = .22 * e + 3. * e * (1. - e) * .8; }
  else if (is(tx, 7.) > .5) { vec2 g = (fract(p / 3.6) - .5) * 3.6; v = 1.15 * smoothstep(.6, -.6, length(g) - 2.4 * sqrt(clamp(v, 0., 1.))) * smoothstep(.02, .12, v); }
  else if (is(tx, 8.) > .5) v *= .18 + .95 * smoothstep(-.1, .5, sin(TAU * u * floor(P / 4.2)));
  else if (is(tx, 9.) > .5) { float e = abs(fbm(p * .13 + 3.) - .5) * 2.; v *= .22 + 1.35 * (1. - smoothstep(.02, .26, e)); }
  float y = ph.y, z = r.w, e = 1., q = fract(y);
  if (z > .5 && z < 1.5) e = .64 + .36 * sin(TAU * y);
  else if (z > 1.5 && z < 2.5) { q = fract(y * .5); q = q < .3 ? smoothstep(0., .3, q) : pow(1. - (q - .3) / .7, 1.6); e = .36 + .76 * q; }
  else if (z > 2.5 && z < 3.5) e = .55 + .5 * max(exp(-pow((q - .28) / .13, 2.)), .7 * exp(-pow((q - .66) / .13, 2.)));
  else if (z > 3.5 && z < 4.5) e = .3 + .8 * pow(.5 + .5 * cos(TAU * (u - y)), 2.);
  else if (z > 4.5 && z < 5.5) e = .34 + .74 * (.5 + .5 * cos(TAU * (4. * u - y)));
  else if (z > 5.5 && z < 6.5) e = .62 + .42 * sin(TAU * y + (p.y - box.y) / box.w * PI);
  else if (z > 6.5 && z < 7.5) { float g = u * 28., i = floor(g), k = fract(g); k = k * k * (3. - 2. * k); float s0 = sin(TAU * (y * (.5 + h1(i)) + h1(i + 40.))), i1 = mod(i + 1., 28.), s1 = sin(TAU * (y * (.5 + h1(i1)) + h1(i1 + 40.))); e = .3 + .85 * smoothstep(-.3, .9, mix(s0, s1, k)); }
  else if (z > 7.5 && z < 8.5) e = .45 + .65 * vn(vec2(y * 1.3, 4.5));
  else if (z > 8.5) e = .34 + .74 * smoothstep(-.5, .5, sin(TAU * y) * clamp((p.x - box.x - box.z * .5) / (box.z * .18), -1., 1.));
  return vec2(clamp(v, 0., 1.3) * e, .5 + .5 * cos(TAU * (x + .15 * d / reach)));
}
void main(){
  vec2 p = vec2(gl_FragCoord.x, view.y - gl_FragCoord.y) / dpr, b = border(p - box.xy - box.zw * .5); float u = b.x, d = b.y;
  vec2 rim = min(p, view / dpr - p); float edge = smoothstep(24., 17., d) * smoothstep(-rad * .85, -rad * .45, d) * smoothstep(0., 6., min(rim.x, rim.y));
  vec3 col = mix(vec3(.541, .518, .486), vec3(.42, .40, .37), light) * .5; float al = ln(d, 1., 0.) * .4; col *= al * 2.;
  if (edge > 0. && edgeOn + sig.x + sig.y > .002) {
    float calm = 1. - .85 * max(sig.x, sig.y);
    vec2 a = voice(now0, count.x, ph0, u, d, p); if (fades.x < 1.) { vec2 o = voice(was0, count.y, ph0, u, d, p); a = vec2(mix(o.x, a.x, fades.x), mix(o.y, a.y, fades.x)); }
    vec2 c = voice(now1, count.z, ph1, u, d, p); if (fades.y < 1.) { vec2 o = voice(was1, count.w, ph1, u, d, p); c = vec2(mix(o.x, c.x, fades.y), mix(o.y, c.y, fades.y)); }
    float A = clamp(a.x * bright, 0., 1.) * edge * calm * edgeOn, C = clamp(c.x * bright * fades.z, 0., 1.) * edge * calm * edgeOn;
    vec3 ia = mix(inkA, inkB, clamp(a.y * spread, 0., 1.)), ic = mix(inkC, inkD, clamp(c.y * spread, 0., 1.));
    col = col * (1. - C) + ic * C; al = al * (1. - C) + C; col = col * (1. - A) + ia * A; al = al * (1. - A) + A;
    if (sig.x > 0.) { float q = fract(sig.z * .42) * 1.8, k = exp(-pow((q - .3) / .14, 2.)) + .7 * exp(-pow((q - .66) / .16, 2.)), e = sig.x * (ln(d, 2.8, 0.) * (.45 + .5 * k) + .25 * k * exp(-abs(d) / 5.)); e = clamp(e, 0., 1.); col = col * (1. - e) + vec3(.84, .235, .19) * e; al = al * (1. - e) + e; }
    if (sig.y > 0.) { float k = PI * rad * .5 / P, sw = (box.z - 2. * rad) / P, sh = (box.w - 2. * rad) / P, x = min(abs(fract(u + k * .5 + .5) - .5), abs(u - (sw + k + sh + k * .5))), e = sig.y * ln(d, 2.8, 0.) * smoothstep(.062, .055, x) * (.7 + .28 * sin(sig.z * 2.)); col = col * (1. - e) + vec3(.83, .60, .16) * e; al = al * (1. - e) + e; }
  }
  if (light > .5) col *= .82;
  gl_FragColor = vec4(col, al);
}`;

const FILL_VERT = `attribute vec2 a; uniform vec2 view; uniform float dpr; uniform vec4 box; void main(){ vec2 p = (box.xy + a * box.zw) * dpr / view; gl_Position = vec4(p.x * 2. - 1., 1. - p.y * 2., 0., 1.); }`;
const FILL_FRAG = `precision highp float;
uniform vec2 view; uniform float dpr, rad, light, power, clock, fade, now, was; uniform vec4 box; uniform vec3 fillA, fillB, drop0, drop1, drop2, drop3;
const float PI = 3.14159265, TAU = 6.2831853;
${NOISE}
float is2(float a, float b){ return abs(a - b) < .5 ? 1. : 0.; }
float aa(float d){ return 1. - smoothstep(-.7, .7, d); }
// one ring of water spreading from a drop. c = place and age in seconds. xy = push, z = light
vec3 ring(vec3 c, vec2 p){ if (c.z < 0. || c.z > 4.) return vec3(0.); vec2 v = p - c.xy; float r = length(v), f = r - c.z * 62., k = smoothstep(0., .18, c.z) * exp(-c.z * .95) * smoothstep(4., 3., c.z) * exp(-f * f / 420.), w = sin(f * .36) * k; return vec3(v / max(r, 6.) * w * 7., w); }
float ridge(vec2 p){ return 1. - abs(2. * vn(p) - 1.); }
// how strong the ink is, and where it sits between the two colours
vec2 surf(float s, vec2 p, vec2 z, float t){
  vec2 q = p / z, m = p - z * .5; float v = .7, h = 0.;
  if (s < .5) { v = .78 + .05 * sin(t * .8); }
  else if (s < 1.5) { float a = .5 + .35 * sin(t * .22); h = smoothstep(-26., 26., dot(m, vec2(cos(a), sin(a))) + 18. * sin(t * .3)); v = .78; }
  else if (s < 2.5) { h = clamp(q.x + .22 * sin(t * .35) + (q.y - .5) * .25, 0., 1.); v = .16 + .84 * h; }
  else if (s < 3.5) { vec2 c = z * vec2(.5 + .34 * sin(t * .27), .5 + .4 * cos(t * .21)); float d = length((p - c) / vec2(z.x * .42, z.y * .85)); v = .14 + .9 * exp(-d * d * 1.5); h = clamp(d * .8, 0., 1.); }
  else if (s < 4.5) { vec2 w = p * vec2(.009, .015); float a = fbm(w + vec2(t * .07, -t * .05)); float b = fbm(w * 1.3 + vec2(a * 2.2 - t * .06, 5. + a * 1.6)); v = .16 + .95 * smoothstep(.22, .75, b); h = smoothstep(.3, .68, a); }
  else if (s < 5.5) { float y = q.y + .05 * sin(q.x * 4. + t * .4); v = .06 + .94 * pow(clamp(y, 0., 1.), 1.7); h = 1. - clamp(y * 1.1, 0., 1.); }
  else if (s < 6.5) { v = .34; h = .25; for (int i = 0; i < 5; i++) { float k = float(i), c = t * .27 + k * .2, n = floor(c); vec3 g = ring(vec3(vec2(h1(n * 7. + k * 3.1 + 1.), h1(n * 5. + k * 9.7 + 2.)) * z, fract(c) * 3.7), p); v += g.z * .95; h += g.z; } }
  else if (s < 7.5) { vec2 w = p * .034; w += .5 * vec2(vn(w * .8 + t * .22), vn(w * .8 - t * .2 + 9.)); float c = min(ridge(w + vec2(t * .16, 0.)), ridge(w * 1.25 + vec2(3., -t * .19))); v = .24 + .85 * pow(c, 3.2) * 1.5; h = smoothstep(.5, .95, c); }
  else if (s < 8.5) { v = .1; for (int i = 0; i < 4; i++) { float k = float(i), y = z.y * (.2 + k * .2) + (7. - k) * sin(p.x * (.022 + k * .006) + t * (.7 - k * .13) * (mod(k, 2.) * 2. - 1.) + k * 2.) + 3. * sin(p.x * .05 - t * .5 + k); float on = aa(y - p.y); v = mix(v, .3 + k * .19, on); h = mix(h, k / 3., on); } }
  else if (s < 9.5) { float f = p.y + 46. * fbm(p * vec2(.008, .014) + vec2(t * .09, 0.)); float l = .5 + .5 * sin(f * .52); v = .14 + .74 * smoothstep(.25, .9, l); h = .5 + .5 * sin(f * .1); }
  else if (s < 10.5) { vec2 g = p + vec2(t * 2.2, 0.); float row = floor(g.y / 13.); g.x += mod(row, 2.) * 6.5; vec2 c = floor(g / 13.), l = (fract(g / 13.) - .5) * 13.; float k = .5 + .5 * sin(c.x * .45 + c.y * .6 - t * .7); v = .1 + .8 * aa(length(l) - 1.8 - 2.5 * k); h = k; }
  else if (s < 11.5) { float f = (p.x + p.y) * .7071 - t * 5., k = abs(fract(f / 22.) - .5) * 22.; h = aa(5.5 - k); v = .26 + .52 * h; }
  else if (s < 12.5) { vec2 g = p / 16. ; vec2 l = (abs(fract(g) - .5) - .5) * 16.; float c = mod(floor(g.x) + floor(g.y), 2.), k = .5 + .5 * sin(floor(g.x) * .5 - floor(g.y) * .7 + t * .6); v = mix(.14, .5 + .32 * k, c); h = c * k; }
  else if (s < 13.5) { vec2 g = p / 19. + 40., e = vec2(1., 1.7320508), a = mod(g, e) - e * .5, b = mod(g - e * .5, e) - e * .5; vec2 o = dot(a, a) < dot(b, b) ? a : b, id = floor((g - o) * 2. + .5); vec2 u = abs(o); float d = (.5 - max(u.x, dot(u, e * .5))) * 19.; float k = .5 + .5 * sin(h2(id) * TAU + t * .7); v = mix(.72, .12 + .42 * k, smoothstep(.4, 1.8, d)); h = k; }
  else if (s < 14.5) { float R = 13., on = 0.; v = .2; for (int i = 0; i < 3; i++) { if (on > .5) break; float row = floor(p.y / (R * .5)) - float(i) + 1.; float ox = mod(row, 2.) * R; float cx = (floor((p.x - ox) / (2. * R) + .5)) * 2. * R + ox; vec2 l = p - vec2(cx, row * R * .5 - R * .5); float d = length(l); if (d < R) { on = 1.; float k = .5 + .5 * sin(cx * .03 + row * .5 - t * .8); v = .18 + .3 * k + .42 * smoothstep(R - 3., R - .8, d) + .1 * smoothstep(R * .5, 0., d); h = k; } } }
  else if (s < 15.5) { vec2 g = abs(fract((p + vec2(0., 3.)) / 34.) - .5) * 34., th = abs(fract((p + 9.) / 34.) - .5) * 34.; float x = aa(g.x - 6.), y = aa(g.y - 6.), k = max(aa(th.x - .8), aa(th.y - .8)); v = .16 + .27 * x + .27 * y + .24 * k + .05 * sin(p.x * .02 + t * .5); h = clamp(y * .6 + k * .6, 0., 1.); }
  else if (s < 16.5) { float f = fbm(p * .013 + vec2(t * .035, t * .02)) * 13., k = abs(fract(f) - .5), g = max(length(vec2(fbm((p + vec2(1., 0.)) * .013 + vec2(t * .035, t * .02)) * 13. - f, fbm((p + vec2(0., 1.)) * .013 + vec2(t * .035, t * .02)) * 13. - f)), .02); v = .1 + .05 * f / 13. + .72 * aa((.5 - k) / g - 1.1); h = f / 13.; }
  else if (s < 17.5) { vec2 g = (p + vec2(t * 1.4, 0.)) / 21., c = floor(g); v = .16; for (int i = 0; i < 9; i++) { float k = float(i); vec2 o = vec2(mod(k, 3.) - 1., floor(k / 3.) - 1.), id = c + o; float a = h2(id + 3.) * TAU, w = 3.2 + 4.2 * h2(id + 11.); vec2 l = (g - id - .5 - .5 * (vec2(h2(id), h2(id + 7.)) - .5)) * 21.; l = mat2(cos(a), sin(a), -sin(a), cos(a)) * l; float on = aa(max(abs(l.x) - w, abs(l.x) * .5 + abs(l.y) - w * .85)); v = mix(v, .5 + .4 * h2(id + 19.), on); h = mix(h, h2(id + 23.), on); } }
  else if (s < 18.5) { v = .12 + .2 * fbm(p * .012 + t * .03); h = .2; for (int i = 0; i < 2; i++) { float k = float(i), cs = 17. + 14. * k; vec2 g = (p + vec2(t * (1. + k), 0.)) / cs, id = floor(g) + 60. * k; vec2 l = (fract(g) - .2 - .6 * vec2(h2(id), h2(id + 5.))) * cs; float b = h2(id + 9.); v += step(.45, b) * (.35 + .5 * sin(t * (.6 + b) + b * 40.) * .7 + .2) * exp(-dot(l, l) / (1.6 + 2.6 * k)) * 1.3; h += .4 * exp(-dot(l, l) / 9.); } }
  else { vec2 g = p / 24.; float a = floor(g.y / .866), b = floor(g.x - g.y * .57735), c = floor(g.x + g.y * .57735); float k = .5 + .5 * sin(h1(a * 3.1 + b * 7.7 + c * 13.3 + 50.) * TAU + t * .6); v = .16 + .62 * k; h = k; }
  return vec2(clamp(v, 0., 1.), clamp(h, 0., 1.));
}
void main(){
  vec2 p = vec2(gl_FragCoord.x, view.y - gl_FragCoord.y) / dpr - box.xy, i = abs(p - box.zw * .5) - box.zw * .5 + rad; float d = length(max(i, 0.)) + min(max(i.x, i.y), 0.) - rad, on = aa(d);
  if (on <= 0.) discard;
  vec3 g = ring(drop0, p) + ring(drop1, p) + ring(drop2, p) + ring(drop3, p); vec2 w = p + g.xy;
  vec2 a = surf(now, w, box.zw, clock); if (fade < 1.) a = mix(surf(was, w, box.zw, clock), a, fade);
  vec3 ink = mix(fillA, fillB, a.y); float al = clamp(a.x + g.z * .45, 0., 1.) * power * on * (1. - .42 * dot(ink, vec3(.3, .59, .11)) * (1. - light));
  // a still, tiny grain hides the steps in slow gradients
  vec4 o = vec4(ink * al, al) + (h2(gl_FragCoord.xy) - .5) / 255. * on; gl_FragColor = clamp(o, 0., 1.);
}`;

function makeCosmic(seed = 7) {
  const me = { seed, feel: FEELINGS.map(() => .5), felt: FEELINGS.map(() => .5), signal: null, lock: {}, plain: false, mode: "auto", fill: null, fillLock: -1, strength: .55, inks: INKS, still: false, lead: null, echo: null, step, uniforms, pick };
  const fade = [1, 1], was = [null, null], ph = [[.13, .2, 3], [.61, .55, 11]], sig = [0, 0, 0]; let echoOn = 0, fillFade = 1, fillWas = 0, fillOn = null, edgeOn = 1, clock = 20; const drops = Array.from({ length: 4 }, () => [0, 0, -1]); let nextDrop = 0;
  me.splash = (x, y) => { if (me.still) return; drops[nextDrop] = [x, y, 0]; nextDrop = (nextDrop + 1) % 4; };
  const near = (v) => v.reduce((sum, w, j) => sum + w * clamp((me.feel[j] - USUAL[j]) / SWING[j], -1.6, 1.6), 0);
  function pickFill() { if (me.fillLock >= 0) return me.fillLock; let best = 0, top = -99; FILL_PULL.forEach((v, i) => { const k = near(v) + (hash(me.seed + 97, i + 1) - .5) * 1.7 + (me.fill === i ? .18 : 0); if (k > top) { top = k; best = i; } }); return best; }
  // calm, warm and curious moments fill the box; sharp and busy ones use the border
  function plan() { if (me.mode !== "auto") return [me.mode === "border" ? 0 : 1, me.mode === "fill" ? 0 : 1]; const k = near([-.3, -.15, .1, 0, .3, -.1, -.3, .3]) + (hash(me.seed + 5, me.fill) - .5) * 1.6; return k > -.12 ? [1, 0] : k > -.62 ? [1, 1] : [0, 1]; }
  function pick(which, held) {
    const out = {};
    SLOTS.forEach((s, k) => {
      const score = NAMES[s].map((name, i) => PULL[s][i].reduce((sum, w, j) => sum + w * clamp((me.feel[j] - USUAL[j]) / SWING[j], -1.6, 1.6), 0) + (hash(me.seed + k * 13, i + 1) - .5) * 1.5 + (held && held[s] === i ? .18 : 0));
      const order = score.map((v, i) => i).sort((a, b) => score[b] - score[a]);
      if (which === 0) out[s] = me.lock[s] ?? order[0];
      else { const free = order.filter((i) => i !== me.lead[s]); out[s] = free[Math.floor(hash(me.seed + 71, k) * 2)]; if (held && free.indexOf(held[s]) >= 0 && free.indexOf(held[s]) < 2) out[s] = held[s]; }
    });
    out.n = held && held.shape === out.shape ? held.n : 5 + Math.floor(hash(me.seed + which * 31, out.shape + 9) * 9);
    return out;
  }
  const same = (a, b) => SLOTS.every((s) => a[s] === b[s]);
  function step(dt) {
    const e = 1 - Math.exp(-dt * 2.2), F = me.felt; me.feel.forEach((v, i) => (F[i] += (v - F[i]) * e));
    if (!me.lead) { me.feel.forEach((v, i) => (F[i] = v)); me.lead = pick(0); me.echo = pick(1); was[0] = me.lead; was[1] = me.echo; }
    ["lead", "echo"].forEach((k, i) => { fade[i] = Math.min(1, fade[i] + dt / .9); if (fade[i] < 1 || (i === 1 && fade[0] < .6)) return; const next = pick(i, me[k]); if (!same(next, me[k])) { was[i] = me[k]; me[k] = next; fade[i] = 0; } });
    if (me.fill === null) { me.fill = fillWas = pickFill(); [fillOn, edgeOn] = plan(); }
    fillFade = Math.min(1, fillFade + dt / .9); if (fillFade >= 1) { const next = pickFill(); if (next !== me.fill) { fillWas = me.fill; me.fill = next; fillFade = 0; } }
    const [wantFill, wantEdge] = plan(), hush = me.signal ? .35 : 1; me.plan = [wantFill, wantEdge]; fillOn += (wantFill * hush - fillOn) * (1 - Math.exp(-dt * 3)); edgeOn += (wantEdge - edgeOn) * (1 - Math.exp(-dt * 3)); if (fillOn < .003) fillOn = 0; if (edgeOn < .003) edgeOn = 0;
    const go = me.still ? 0 : dt;
    clock += go * (.45 + .9 * F[5] + .35 * F[0]); drops.forEach((d) => { if (d[2] >= 0) { d[2] += dt; if (d[2] > 4) d[2] = -1; } });
    const [urg, , play, , , en, ten] = F, pace = .035 + .11 * en + .07 * urg, beat = .15 + .24 * en + .2 * urg + .08 * play;
    ph[0][0] += go * pace; ph[0][1] += go * beat; ph[0][2] += go * (.5 + 1.1 * en + .5 * ten);
    ph[1][0] += go * pace * .62; ph[1][1] += go * beat * .7; ph[1][2] += go * (.4 + .8 * en);
    sig[0] += ((me.signal === "error" ? 1 : 0) - sig[0]) * (1 - Math.exp(-dt * 4)); sig[1] += ((me.signal === "needs" ? 1 : 0) - sig[1]) * (1 - Math.exp(-dt * 6)); sig[2] += go;
    for (const i of [0, 1]) if (sig[i] < .004) sig[i] = 0;
    echoOn += ((me.plain ? 0 : .22 + .3 * F[7] + .2 * F[5]) - echoOn) * e;
  }
  const ink = (q) => { const f = (q - Math.floor(q)) * 6, i = Math.floor(f), t = f - i; return me.inks[i % 6].map((v, k) => (v + (me.inks[(i + 1) % 6][k] - v) * t) / 255); };
  function uniforms() {
    const [urg, foc, play, con, warm, en, ten, won] = me.felt, base = .02 + .3 * hash(me.seed, 3) + .22 * (1 - warm) + .1 * won, v = (r) => [r.shape, r.motion, r.texture, r.rhythm];
    return { edge: { edgeOn, now0: v(me.lead), was0: v(was[0]), now1: v(me.echo), was1: v(was[1]), fades: [ease(fade[0]), ease(fade[1]), echoOn, 0], count: [me.lead.n, was[0].n, me.echo.n, was[1].n], ph0: ph[0], ph1: ph[1], sig, bright: .72 + .3 * en + .12 * con - .06 * foc, thick: 1.9 + 1.5 * en + .7 * con, reach: 8 + 7 * en + 4 * play + 2 * won, turb: clamp(ten + .4 * won, 0, 1), spread: .35 + .65 * Math.max(play, won), inkA: ink(base), inkB: ink(base + .2 + .15 * play), inkC: ink(base + .38), inkD: ink(base + .55) }, fill: { now: me.fill, was: fillWas, fade: ease(fillFade), clock, power: fillOn * (.14 + .4 * me.strength), fillA: ink(base + .06), fillB: ink(base + .3 + .25 * Math.max(play, won)), drop0: drops[0], drop1: drops[1], drop2: drops[2], drop3: drops[3] } };
  }
  return me;
}

// Two small programs: one fills the box, one draws a ring around it. Anything switched off costs nothing.
function makePainter(gl) {
  const build = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const kit = (vert, frag) => {
    const prog = gl.createProgram(); gl.attachShader(prog, build(gl.VERTEX_SHADER, vert)); gl.attachShader(prog, build(gl.FRAGMENT_SHADER, frag)); gl.linkProgram(prog);
    const buffer = gl.createBuffer(), loc = {}; let at = 0;
    return { check: () => { if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog) || "link failed"); at = gl.getAttribLocation(prog, "a"); }, use: () => { gl.useProgram(prog); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0); }, load: (q) => gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(q), gl.STATIC_DRAW), set: (k, v) => { const l = k in loc ? loc[k] : (loc[k] = gl.getUniformLocation(prog, k)); if (typeof v === "number") gl.uniform1f(l, v); else gl["uniform" + v.length + "fv"](l, v); } };
  };
  const inside = kit(FILL_VERT, FILL_FRAG), ring = kit(VERT, FRAG); let last = "";
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
  // call once before the first paint; waits for the shaders and throws if they failed
  const ready = () => { inside.check(); ring.check(); inside.use(); inside.load([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]); };
  const paint = (W, H, dpr, box, rad, light, values, keep) => {
    gl.viewport(0, 0, W, H); if (!keep) gl.clear(gl.COLOR_BUFFER_BIT); if (values.fill.power > 0) paint.fill(W, H, dpr, box, rad, light, values.fill);
    ring.use(); const key = [W, H, dpr, box, rad].join();
    if (key !== last) {
      last = key; const w = W / dpr, h = H / dpr, [x, y, bw, bh] = box, o = 24, n = rad * .9, X = (v) => (clamp(v, 0, w) / w) * 2 - 1, Y = (v) => 1 - (clamp(v, 0, h) / h) * 2, q = [];
      const quad = (l, t, r, b) => q.push(X(l), Y(t), X(r), Y(t), X(l), Y(b), X(l), Y(b), X(r), Y(t), X(r), Y(b));
      quad(x - o, y - o, x + bw + o, y + n); quad(x - o, y + bh - n, x + bw + o, y + bh + o); quad(x - o, y + n, x + n, y + bh - n); quad(x + bw - n, y + n, x + bw + o, y + bh - n);
      ring.load(q); ring.set("view", [W, H]); ring.set("dpr", dpr); ring.set("box", box); ring.set("rad", rad);
    }
    ring.set("light", light ? 1 : 0); for (const k in values.edge) ring.set(k, values.edge[k]); gl.drawArrays(gl.TRIANGLES, 0, 24);
  };
  paint.fill = (W, H, dpr, box, rad, light, values) => { inside.use(); inside.set("view", [W, H]); inside.set("dpr", dpr); inside.set("box", box); inside.set("rad", rad); inside.set("light", light ? 1 : 0); for (const k in values) inside.set(k, values[k]); gl.drawArrays(gl.TRIANGLES, 0, 6); };
  paint.ready = ready;
  return paint;
}

export { FEELINGS, FILL_NAMES, INKS, USUAL, makeCosmic, makePainter };
