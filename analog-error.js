// HEIMDALL — effet d'écran cathodique.
// Portage WebGL2 du composant TouchDesigner « Analog Error v2.0 » de Decaying Sun (Nicklas Mathews),
// utilisé avec l'autorisation de l'auteur. Les mentions de droits de chaque shader sont gardées telles quelles.
//
// Fonctionnement : le contenu de l'écran (fond, logo, textes, barres) est redessiné dans une image,
// qui passe par les 5 étages du composant (Encode → Decode → Tape → Dub → Color), comme dans TouchDesigner.
// La seule différence : l'étage Tape est un « compute shader » qui parcourt chaque ligne d'un bout à l'autre ;
// WebGL n'en a pas, donc l'accumulation de phase le long de la ligne est faite par une somme préfixe
// (quelques passes), puis chaque point rejoue les 32 points qui le précèdent (les filtres ont alors oublié
// leur état de départ : le résultat est le même qu'en parcourant toute la ligne).
// Sans WebGL2 (ou sans rendu en nombres flottants), rien ne change : l'ancien effet CSS reste affiché.
(() => {
  'use strict';
  // Réglages du composant (onglet Signal) : valeurs par défaut du composant.
  const DEFAULTS = {
    Angle: 0,          // 0 L->R, 1 R->L, 2 B->T, 3 T->B
    Phase: 0,          // 0 = 0°, 1 = 90°, 2 = 180°, 3 = 270°
    Density: 0.767,
    Strength: 0.5,
    Bipolar: 0,
    Bend: 0.4,
    Rainbow: 0.192,    // « Cross Color »
    Noise: 0,          // « Signal Noise »
    Sharpen: 0,
    Ghost: 0,
    Ghostdelay: 0,     // « Ghost Offset »
    Flicker: 0,
    Saturation: 1,
    Mask: 0,
    Thresholdmin: 0,
    Thresholdmax: 1,
    Thresholdsoft: 0,
    Isolate: 0
  };

  const VERT = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;
  const HEAD = `#version 300 es
precision highp float;
precision highp int;
`;

  // ---------------------------------------------------------------- Encode
  const ENC = HEAD + `
// ================================================================
// DECAYING SUN - Analog Error v2.0 - Encode
// (c) 2026 Nicklas Mathews / Decaying Sun. All rights reserved.
//
// This component is licensed, not sold. Decaying Sun retains all
// right, title, and interest in this component, including all
// source code.
//
// PERMITTED USE
// You may use this component in your own personal or commercial
// work, including paid client projects. You may adjust its
// parameters and integrate it into your own setup as needed.
// For studio or team use, a studio license is required.
//
// PROHIBITED USE
// You may not:
// - Share, sell, sublicense, or pass this component on to anyone
//   else, whole or in part, in any form
// - Pull out, copy, or repurpose any shader logic or technique
//   from this component for use elsewhere
// - Study or take apart the internal workings in order to build
//   something similar
// - Use this component in a tutorial, course, or breakdown
//   without asking first
// - Remove or change the copyright notice or version info
// - Present this component, or any part of it, as your own work
//
// Provided "as is," without warranty of any kind.
//
// Full license terms: https://www.decayingsun.com/license
// ================================================================

out vec4 fragColor;
uniform sampler2D sIn0;
uniform float uPhase;
uniform float uNoise;
uniform float uAngle;
float hash21(vec2 p){
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 19.19);
    return fract(p.x * p.y);
}
vec3 toYIQ(vec3 c){
    return vec3(dot(c, vec3(0.299,  0.587,  0.114)),
                dot(c, vec3(0.5959,-0.2746,-0.3213)),
                dot(c, vec3(0.2115,-0.5227, 0.3112)));
}
bool colScan(){ return int(uAngle + 0.5) >= 2; }
ivec2 mapAL(int s, int r){ return colScan() ? ivec2(r, s) : ivec2(s, r); }
int lineXi(int r){ return (r * int(uPhase + 0.5)) & 3; }
vec3 tapYIQ(int s, int r, int slen){
    return toYIQ(texelFetch(sIn0, mapAL(clamp(s, 0, slen - 1), r), 0).rgb);
}
float gw(float k, float sig){ return exp(-0.5 * k * k / (sig * sig)); }
void main()
{
    ivec2 res = textureSize(sIn0, 0);
    ivec2 px = ivec2(gl_FragCoord.xy);
    bool col = colScan();
    int s = col ? px.y : px.x;
    int r = col ? px.x : px.y;
    int slen = col ? res.y : res.x;
    vec4 src = texelFetch(sIn0, px, 0);
    float Y = toYIQ(src.rgb).x;
    float I = 0.0; float wI = 0.0;
    for (int k = -5; k <= 5; k++){ float w = gw(float(k), 1.6); I += w * tapYIQ(s + k, r, slen).y; wI += w; }
    float Q = 0.0; float wQ = 0.0;
    for (int k = -9; k <= 9; k++){ float w = gw(float(k), 3.0); Q += w * tapYIQ(s + k, r, slen).z; wQ += w; }
    I /= wI;
    Q /= wQ;
    int ph = (s + lineXi(r)) & 3;
    float cs = (ph == 0) ? 1.0 : ((ph == 2) ? -1.0 : 0.0);
    float sn = (ph == 1) ? 1.0 : ((ph == 3) ? -1.0 : 0.0);
    float comp = Y + 2.0 * (I * cs + Q * sn);
    float fr = 100000.0;
    float n = 0.0;
    for (int k = 0; k < 10; k++) n += pow(0.5, float(k + 1)) * (hash21(vec2(float(s - k) + fr * 7.13, float(r) * 1.31 + fr * 0.71)) * 2.0 - 1.0);
    comp += n * uNoise;
    fragColor = vec4(comp, 0.0, 0.0, src.a);
}`;

  // ---------------------------------------------------------------- Decode
  const DEC = HEAD + `
// ================================================================
// DECAYING SUN - Analog Error v2.0 - Decode
// (c) 2026 Nicklas Mathews / Decaying Sun. All rights reserved.
//
// This component is licensed, not sold. Decaying Sun retains all
// right, title, and interest in this component, including all
// source code.
//
// PERMITTED USE
// You may use this component in your own personal or commercial
// work, including paid client projects. You may adjust its
// parameters and integrate it into your own setup as needed.
// For studio or team use, a studio license is required.
//
// PROHIBITED USE
// You may not:
// - Share, sell, sublicense, or pass this component on to anyone
//   else, whole or in part, in any form
// - Pull out, copy, or repurpose any shader logic or technique
//   from this component for use elsewhere
// - Study or take apart the internal workings in order to build
//   something similar
// - Use this component in a tutorial, course, or breakdown
//   without asking first
// - Remove or change the copyright notice or version info
// - Present this component, or any part of it, as your own work
//
// Provided "as is," without warranty of any kind.
//
// Full license terms: https://www.decayingsun.com/license
// ================================================================

out vec4 fragColor;
uniform sampler2D sIn0;
uniform float uPhase;
uniform float uAngle;
bool colScan(){ return int(uAngle + 0.5) >= 2; }
ivec2 mapAL(int s, int r){ return colScan() ? ivec2(r, s) : ivec2(s, r); }
int lineXi(int r){ return (r * int(uPhase + 0.5)) & 3; }
float h5(int k){ return (k == 2 || k == -2) ? 0.125 : 0.25; }
float tapC(int s, int r, int slen){
    return texelFetch(sIn0, mapAL(clamp(s, 0, slen - 1), r), 0).r;
}
float lumAt(int s, int r, int slen){
    float y = 0.0;
    for (int k = -2; k <= 2; k++) y += h5(k) * tapC(s + k, r, slen);
    return y;
}
void main()
{
    ivec2 res = textureSize(sIn0, 0);
    ivec2 px = ivec2(gl_FragCoord.xy);
    bool col = colScan();
    int s = col ? px.y : px.x;
    int r = col ? px.x : px.y;
    int slen = col ? res.y : res.x;
    vec4 src = texelFetch(sIn0, px, 0);
    int xi = lineXi(r);
    float Y = lumAt(s, r, slen);
    float I = 0.0;
    float Q = 0.0;
    for (int k = -2; k <= 2; k++){
        int n = s + k;
        float c = tapC(n, r, slen) - lumAt(n, r, slen);
        int ph = (n + xi) & 3;
        float cs = (ph == 0) ? 1.0 : ((ph == 2) ? -1.0 : 0.0);
        float sn = (ph == 1) ? 1.0 : ((ph == 3) ? -1.0 : 0.0);
        I += h5(k) * c * cs;
        Q += h5(k) * c * sn;
    }
    fragColor = vec4(Y, I, Q, src.a);
}`;

  // ---------------------------------------------------------------- Tape (partie commune aux 3 passes)
  const TAPE_COMMON = HEAD + `
// ================================================================
// DECAYING SUN - Analog Error v2.0 - Tape
// (c) 2026 Nicklas Mathews / Decaying Sun. All rights reserved.
//
// This component is licensed, not sold. Decaying Sun retains all
// right, title, and interest in this component, including all
// source code.
//
// PERMITTED USE
// You may use this component in your own personal or commercial
// work, including paid client projects. You may adjust its
// parameters and integrate it into your own setup as needed.
// For studio or team use, a studio license is required.
//
// PROHIBITED USE
// You may not:
// - Share, sell, sublicense, or pass this component on to anyone
//   else, whole or in part, in any form
// - Pull out, copy, or repurpose any shader logic or technique
//   from this component for use elsewhere
// - Study or take apart the internal workings in order to build
//   something similar
// - Use this component in a tutorial, course, or breakdown
//   without asking first
// - Remove or change the copyright notice or version info
// - Present this component, or any part of it, as your own work
//
// Provided "as is," without warranty of any kind.
//
// Full license terms: https://www.decayingsun.com/license
// ================================================================

out vec4 fragColor;
uniform sampler2D sIn0;   // sortie de Decode
uniform sampler2D sIn1;   // image d'origine (référence pour le masque de luminance)
uniform float uDensity;
uniform float uStrength;
uniform float uBipolar;
uniform float uBend;
uniform float uSharpen;
uniform float uGhost;
uniform float uGhostdelay;
uniform float uFlicker;
uniform float uFrame;
uniform float uAngle;
uniform float uThresholdon;
uniform float uThresholdmin;
uniform float uThresholdmax;
uniform float uThresholdsoft;
int rW; int rH; int rDir;
float hash21(vec2 p){
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 19.19);
    return fract(p.x * p.y);
}
float vnoise(vec2 p){
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
ivec2 stepAt(int s, int r){
    if (rDir == 0) return ivec2(s, r);
    if (rDir == 1) return ivec2(rW - 1 - s, r);
    if (rDir == 2) return ivec2(r, s);
    return ivec2(r, rH - 1 - s);
}
// Inverse de stepAt : position le long de la ligne (s) et numéro de ligne (r) d'un pixel.
void toSR(ivec2 q, out int s, out int r){
    if (rDir == 0) { s = q.x; r = q.y; }
    else if (rDir == 1) { s = rW - 1 - q.x; r = q.y; }
    else if (rDir == 2) { s = q.y; r = q.x; }
    else { s = rH - 1 - q.y; r = q.x; }
}
vec4 tapS(ivec2 q){
    q.x = clamp(q.x, 0, rW - 1);
    q.y = clamp(q.y, 0, rH - 1);
    return texelFetch(sIn0, q, 0);
}
float refLum(ivec2 q){
    q.x = clamp(q.x, 0, rW - 1);
    q.y = clamp(q.y, 0, rH - 1);
    return dot(texelFetch(sIn1, q, 0).rgb, vec3(0.299, 0.587, 0.114));
}
float lumaWindow(float L){
    float e = max(uThresholdsoft, 0.0001);
    float lo = smoothstep(uThresholdmin - e, uThresholdmin + e, L);
    float hi = 1.0 - smoothstep(uThresholdmax - e, uThresholdmax + e, L);
    return clamp(lo * hi, 0.0, 1.0);
}
// (Pas de deuxième entrée « Input Mask » sur une page : seul le masque de luminance existe.)
float openAt(ivec2 q){
    float o = 1.0;
    if (uThresholdon >= 0.5) o *= lumaWindow(refLum(q));
    return o;
}
vec3 lpCoef(float w){
    float K = tan(0.5 * w);
    float n = 1.0 / (1.0 + 1.41421356 * K + K * K);
    return vec3(K * K * n, 2.0 * (K * K - 1.0) * n, (1.0 - 1.41421356 * K + K * K) * n);
}
float lpRun(vec3 c, float x, inout vec4 st){
    float y = c.x * (x + 2.0 * st.x + st.y) - c.y * st.z - c.z * st.w;
    st = vec4(x, st.x, y, st.z);
    return y;
}
float gw(float k, float sig){ return exp(-0.5 * k * k / (sig * sig)); }
void setup(){
    ivec2 res = textureSize(sIn0, 0);
    rW = res.x;
    rH = res.y;
    rDir = int(uAngle + 0.5);
}
float lvlAt(float fr){
    return 1.0 + uFlicker * ((hash21(vec2(uFrame * 0.61, 3.7)) * 2.0 - 1.0) * 0.5 + (vnoise(vec2(fr / 40.0 + uFrame * 0.9, uFrame * 0.13)) * 2.0 - 1.0) * 0.5);
}
float yAt(int s, int r, float lvl, int gd){
    float Y = tapS(stepAt(s, r)).r * lvl;
    if (uGhost != 0.0){
        Y += uGhost * tapS(stepAt(s - gd, r)).r * lvl;
    }
    return Y;
}
`;
  // Passe 1 : déviation de phase de chaque point (dphi).
  const TAPE_DPHI = TAPE_COMMON + `
void main(){
    setup();
    ivec2 q = ivec2(gl_FragCoord.xy);
    int s; int r; toSR(q, s, r);
    float lvl = lvlAt(float(r));
    float Y = yAt(s, r, lvl, int(uGhostdelay + 0.5));
    float dphi = uBend * 2.0 * (0.87 * Y - 0.333) * openAt(q);
    fragColor = vec4(dphi, 0.0, 0.0, 1.0);
}`;
  // Passes 2… : somme préfixe le long de la ligne (sig = somme des dphi jusqu'au point compris).
  const TAPE_SCAN = TAPE_COMMON + `
uniform sampler2D sAcc;
uniform int uOff;
void main(){
    setup();
    ivec2 q = ivec2(gl_FragCoord.xy);
    int s; int r; toSR(q, s, r);
    float v = texelFetch(sAcc, q, 0).r;
    if (s >= uOff) v += texelFetch(sAcc, stepAt(s - uOff, r), 0).r;
    fragColor = vec4(v, 0.0, 0.0, 1.0);
}`;
  // Dernière passe : la chaîne de la bande, rejouée sur les 32 points qui précèdent.
  const TAPE_RUN = TAPE_COMMON + `
uniform sampler2D sSig;
const int WARM = 32;
const float TAU = 6.28318531;
void main()
{
    setup();
    ivec2 q0 = ivec2(gl_FragCoord.xy);
    int s; int r; toSR(q0, s, r);
    float fr = float(r);
    float lvl = lvlAt(fr);
    float omega = uDensity * 0.78539816;
    float inv = max(-uDensity, 0.0);
    bool whiteLines = uDensity < 0.0;
    bool bipolar = uBipolar >= 0.5;
    float dev = uBend * 2.0;
    vec3 cEnv = lpCoef(1.57079633);
    vec3 cSh = lpCoef(0.78539816);
    int gd = int(uGhostdelay + 0.5);
    vec4 sE1 = vec4(0.0); vec4 sE2 = vec4(0.0);
    vec4 sI1 = vec4(0.0); vec4 sI2 = vec4(0.0);
    vec4 sC1 = vec4(0.0); vec4 sC2 = vec4(0.0);
    vec4 sF1 = vec4(0.0); vec4 sF2 = vec4(0.0);
    vec4 sB = vec4(0.0); vec4 sS = vec4(0.0);
    float prem = 0.0;
    bool first = true;
    int s0 = max(0, s - WARM);
    if (s0 > 0) prem = sin(mod(float(s0 - 1) * omega + texelFetch(sSig, stepAt(s0 - 1, r), 0).r, TAU));
    float Yo = 0.0;
    float openS = 1.0;
    for (int t = s0; t <= s; t++){
        ivec2 q = stepAt(t, r);
        float open = openAt(q);
        float Y = yAt(t, r, lvl, gd);
        if (first){
            sC1 = vec4(Y); sC2 = vec4(Y); sF1 = vec4(Y); sF2 = vec4(Y); sB = vec4(Y); sS = vec4(Y);
            first = false;
        }
        float dphi = dev * (0.87 * Y - 0.333) * open;
        float sig = texelFetch(sSig, q, 0).r;
        float m = sin(mod(float(t) * omega + sig, TAU));
        float dem = abs(m - prem);
        prem = m;
        float slope = abs(sin(0.5 * (omega + dphi)));
        float nrm = 1.0 / max(2.0 * slope, 0.0001);
        float demn = dem * nrm;
        float idealn = 1.27323954 * slope * nrm;
        float e = lpRun(cEnv, lpRun(cEnv, demn, sE1), sE2);
        float ei = lpRun(cEnv, lpRun(cEnv, idealn, sI1), sI2);
        float yc = lpRun(cEnv, lpRun(cEnv, Y, sC1), sC2);
        float yinv = Y;
        if (Y < 0.38275862){
            yinv = mix(Y, 0.76551724 - Y, open);
        }
        float yf = lpRun(cEnv, lpRun(cEnv, yinv, sF1), sF2);
        float yb0 = mix(yc, yf, inv);
        float Yb = lpRun(cEnv, yb0, sB);
        float tq = tan(abs(omega + dphi));
        float comp = 1.0 + tq * tq * tq * tq;
        float rn = (e - ei) * comp / 0.42441318;
        float Yl = Yb;
        if (bipolar){
            Yl = Yb + 0.5 * uStrength * clamp(rn, -1.0, 1.0) * open;
        } else if (whiteLines){
            Yl = mix(Yb, 1.0, uStrength * clamp(rn, 0.0, 1.0));
        } else {
            Yl = Yb * (1.0 - uStrength * clamp(-rn, 0.0, 1.0));
        }
        float Ys = lpRun(cSh, Yl, sS);
        Yo = Yl + (Yl - Ys) * uSharpen;
        openS = open;
    }
    float I = 0.0;
    float Q = 0.0;
    float wt = 0.0;
    for (int k = -8; k <= 8; k++){
        float w = gw(float(k), 2.5);
        vec4 cc = tapS(stepAt(s + k, r));
        float ci = cc.g;
        float cq = cc.b;
        if (uGhost != 0.0){
            vec4 g = tapS(stepAt(s + k - gd, r));
            ci += uGhost * g.g;
            cq += uGhost * g.b;
        }
        I += w * ci;
        Q += w * cq;
        wt += w;
    }
    I = I / wt * lvl;
    Q = Q / wt * lvl;
    fragColor = vec4(Yo, I, Q, openS);
}`;

  // ---------------------------------------------------------------- Dub
  const DUB = HEAD + `
// ================================================================
// DECAYING SUN - Analog Error v2.0 - Dub
// (c) 2026 Nicklas Mathews / Decaying Sun. All rights reserved.
//
// This component is licensed, not sold. Decaying Sun retains all
// right, title, and interest in this component, including all
// source code.
//
// PERMITTED USE
// You may use this component in your own personal or commercial
// work, including paid client projects. You may adjust its
// parameters and integrate it into your own setup as needed.
// For studio or team use, a studio license is required.
//
// PROHIBITED USE
// You may not:
// - Share, sell, sublicense, or pass this component on to anyone
//   else, whole or in part, in any form
// - Pull out, copy, or repurpose any shader logic or technique
//   from this component for use elsewhere
// - Study or take apart the internal workings in order to build
//   something similar
// - Use this component in a tutorial, course, or breakdown
//   without asking first
// - Remove or change the copyright notice or version info
// - Present this component, or any part of it, as your own work
//
// Provided "as is," without warranty of any kind.
//
// Full license terms: https://www.decayingsun.com/license
// ================================================================

out vec4 fragColor;
uniform sampler2D sIn0;
uniform float uRainbow;
uniform float uPhase;
uniform float uAngle;
bool colScan(){ return int(uAngle + 0.5) >= 2; }
ivec2 mapAL(int s, int r){ return colScan() ? ivec2(r, s) : ivec2(s, r); }
int lineXi(int r){ return (r * int(uPhase + 0.5)) & 3; }
float h5(int k){ return (k == 2 || k == -2) ? 0.125 : 0.25; }
float compAt(int s, int r, int slen, int xi){
    int n = clamp(s, 0, slen - 1);
    vec4 p = texelFetch(sIn0, mapAL(n, r), 0);
    int ph = (n + xi) & 3;
    float cs = (ph == 0) ? 1.0 : ((ph == 2) ? -1.0 : 0.0);
    float sn = (ph == 1) ? 1.0 : ((ph == 3) ? -1.0 : 0.0);
    return p.r + 2.0 * (p.g * cs + p.b * sn);
}
float lumAt(int s, int r, int slen, int xi){
    float y = 0.0;
    for (int k = -2; k <= 2; k++) y += h5(k) * compAt(s + k, r, slen, xi);
    return y;
}
void main()
{
    ivec2 res = textureSize(sIn0, 0);
    ivec2 px = ivec2(gl_FragCoord.xy);
    bool col = colScan();
    int s = col ? px.y : px.x;
    int r = col ? px.x : px.y;
    int slen = col ? res.y : res.x;
    vec4 src = texelFetch(sIn0, px, 0);
    int xi = lineXi(r);
    float Y = lumAt(s, r, slen, xi);
    float I = 0.0;
    float Q = 0.0;
    for (int k = -2; k <= 2; k++){
        int n = s + k;
        float c = compAt(n, r, slen, xi) - lumAt(n, r, slen, xi);
        int ph = (clamp(n, 0, slen - 1) + xi) & 3;
        float cs = (ph == 0) ? 1.0 : ((ph == 2) ? -1.0 : 0.0);
        float sn = (ph == 1) ? 1.0 : ((ph == 3) ? -1.0 : 0.0);
        I += h5(k) * c * cs;
        Q += h5(k) * c * sn;
    }
    float Yo = mix(src.r, Y, uRainbow);
    float Io = src.g + uRainbow * 10.0 * (I - src.g);
    float Qo = src.b + uRainbow * 10.0 * (Q - src.b);
    fragColor = vec4(Yo, Io, Qo, src.a);
}`;

  // ---------------------------------------------------------------- Color (+ « Isolate »)
  const COLOR = HEAD + `
// ================================================================
// DECAYING SUN - Analog Error v2.0 - Color
// (c) 2026 Nicklas Mathews / Decaying Sun. All rights reserved.
//
// This component is licensed, not sold. Decaying Sun retains all
// right, title, and interest in this component, including all
// source code.
//
// PERMITTED USE
// You may use this component in your own personal or commercial
// work, including paid client projects. You may adjust its
// parameters and integrate it into your own setup as needed.
// For studio or team use, a studio license is required.
//
// PROHIBITED USE
// You may not:
// - Share, sell, sublicense, or pass this component on to anyone
//   else, whole or in part, in any form
// - Pull out, copy, or repurpose any shader logic or technique
//   from this component for use elsewhere
// - Study or take apart the internal workings in order to build
//   something similar
// - Use this component in a tutorial, course, or breakdown
//   without asking first
// - Remove or change the copyright notice or version info
// - Present this component, or any part of it, as your own work
//
// Provided "as is," without warranty of any kind.
//
// Full license terms: https://www.decayingsun.com/license
// ================================================================

out vec4 fragColor;
uniform sampler2D sIn0;
uniform sampler2D sIn1;
uniform float uSaturation;
uniform float uIsolate;
// Conversions RGB <-> HSV (teinte de 0 à 1), comme TDRGBToHSV / TDHSVToRGB.
vec3 rgb2hsv(vec3 c){
    vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    float e = 1.0e-10;
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsv2rgb(vec3 c){
    vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
void main()
{
    ivec2 px = ivec2(gl_FragCoord.xy);
    vec4 src = texelFetch(sIn0, px, 0);
    vec4 orig = texelFetch(sIn1, px, 0);
    float open = src.a;
    vec3 yiq = src.rgb;
    vec3 rgb = vec3(dot(yiq, vec3(1.0,  0.956,  0.619)),
                    dot(yiq, vec3(1.0, -0.272, -0.647)),
                    dot(yiq, vec3(1.0, -1.106,  1.703)));
    vec3 hsv = rgb2hsv(clamp(rgb, 0.0, 1.0));
    hsv.y *= uSaturation;
    rgb = hsv2rgb(hsv);
    vec3 outRGB = mix(orig.rgb, rgb, open);
    // Isolate : l'effet seulement là où l'image d'origine n'est pas noire.
    if (uIsolate >= 0.5) outRGB *= step(0.0001, dot(orig.rgb, vec3(0.299, 0.587, 0.114)));
    fragColor = vec4(outRGB, 1.0);
}`;

  // ================================================================ Moteur WebGL2
  function makeEngine(canvas, P) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const vs = sh(gl.VERTEX_SHADER, VERT);
    const prog = (fs) => {
      const p = gl.createProgram(); gl.attachShader(p, vs); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
      return { p, u };
    };
    const P_ENC = prog(ENC), P_DEC = prog(DEC), P_DPHI = prog(TAPE_DPHI), P_SCAN = prog(TAPE_SCAN), P_RUN = prog(TAPE_RUN), P_DUB = prog(DUB), P_COL = prog(COLOR);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DITHER); gl.disable(gl.BLEND);
    let W = 0, H = 0, T = {};
    const tex = (ifmt, fmt, type) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, W, H, 0, fmt, type, null); return t; };
    const target = (ifmt, fmt, type) => { const t = tex(ifmt, fmt, type), f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer'); return { t, f }; };
    const size = (w, h) => {
      if (w === W && h === H) return;
      for (const v of Object.values(T)) { if (v.f) gl.deleteFramebuffer(v.f); gl.deleteTexture(v.t || v); }
      W = canvas.width = w; H = canvas.height = h;
      T = {
        src: { t: tex(gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE) },
        enc: target(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT), dec: target(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT),
        a: target(gl.R32F, gl.RED, gl.FLOAT), b: target(gl.R32F, gl.RED, gl.FLOAT),
        tape: target(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT), dub: target(gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT)
      };
    };
    const bind = (pr, unit, name, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); if (pr.u[name]) gl.uniform1i(pr.u[name], unit); };
    const set = (pr, vals) => { for (const [k, v] of Object.entries(vals)) if (pr.u[k]) (Number.isInteger(v) && k === 'uOff' ? gl.uniform1i : gl.uniform1f).call(gl, pr.u[k], v); };
    const pass = (pr, out, ins, vals) => {
      gl.useProgram(pr.p); gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.f : null); gl.viewport(0, 0, W, H);
      ins.forEach(([name, t], i) => bind(pr, i, name, t)); set(pr, vals);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const render = (source, frame) => {
      size(source.width, source.height);
      gl.bindTexture(gl.TEXTURE_2D, T.src.t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); // même sens que les images de TouchDesigner (origine en bas)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
      const tapeVals = { uDensity: P.Density, uStrength: P.Strength, uBipolar: P.Bipolar, uBend: P.Bend, uSharpen: P.Sharpen, uGhost: P.Ghost, uGhostdelay: P.Ghostdelay, uFlicker: P.Flicker, uFrame: frame, uAngle: P.Angle, uThresholdon: P.Mask, uThresholdmin: P.Thresholdmin, uThresholdmax: P.Thresholdmax, uThresholdsoft: P.Thresholdsoft };
      pass(P_ENC, T.enc, [['sIn0', T.src.t]], { uPhase: P.Phase, uNoise: P.Noise, uAngle: P.Angle });
      pass(P_DEC, T.dec, [['sIn0', T.enc.t]], { uPhase: P.Phase, uAngle: P.Angle });
      pass(P_DPHI, T.a, [['sIn0', T.dec.t], ['sIn1', T.src.t]], tapeVals);
      const len = P.Angle >= 2 ? H : W;
      let acc = T.a, other = T.b;
      for (let off = 1; off < len; off *= 2) { pass(P_SCAN, other, [['sIn0', T.dec.t], ['sIn1', T.src.t], ['sAcc', acc.t]], { ...tapeVals, uOff: off }); [acc, other] = [other, acc]; }
      pass(P_RUN, T.tape, [['sIn0', T.dec.t], ['sIn1', T.src.t], ['sSig', acc.t]], tapeVals);
      pass(P_DUB, T.dub, [['sIn0', T.tape.t]], { uRainbow: P.Rainbow, uPhase: P.Phase, uAngle: P.Angle });
      pass(P_COL, null, [['sIn0', T.dub.t], ['sIn1', T.src.t]], { uSaturation: P.Saturation, uIsolate: P.Isolate });
    };
    const destroy = () => { const l = gl.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); };
    return { render, destroy, gl };
  }

  // ================================================================ Le contenu de l'écran, redessiné dans une image
  const mixHex = (a, b, p) => { const h = (s) => { s = String(s).trim(); const m = /rgba?\(([^)]+)\)/.exec(s); if (m) return m[1].split(/[\s,]+/).slice(0, 3).map(Number); s = s.replace('#', ''); if (s.length === 3) s = s.replace(/./g, '$&$&'); return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) || 0); }; const A = h(a), B = h(b); return 'rgb(' + A.map((v, i) => Math.round(v * p + B[i] * (1 - p))).join(',') + ')'; };
  // Dégradé radial CSS « ellipse at X% Y% » (taille farthest-corner).
  function radial(ctx, w, h, cxp, cyp, stops) {
    const cx = w * cxp, cy = h * cyp, dx = Math.max(cx, w - cx), dy = Math.max(cy, h - cy), rx = dx * Math.SQRT2, ry = dy * Math.SQRT2;
    ctx.save(); ctx.translate(cx, cy); ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx); for (const [o, c] of stops) g.addColorStop(o, c);
    ctx.fillStyle = g; ctx.fillRect(-cx, -cy / (ry / rx), w, h / (ry / rx)); ctx.restore();
  }
  let logoPath = null;
  const getLogo = () => {
    if (logoPath) return logoPath;
    const sym = document.getElementById('logo'); if (!sym) return null;
    let d = '';
    for (const n of sym.children) {
      const t = n.tagName.toLowerCase();
      if (t === 'path') d += n.getAttribute('d');
      else if (t === 'polygon') { const p = n.getAttribute('points').trim().split(/[\s,]+/).map(Number); d += 'M' + p.slice(0, 2).join(' '); for (let i = 2; i < p.length; i += 2) d += 'L' + p[i] + ' ' + p[i + 1]; d += 'Z'; }
      else if (t === 'rect') { const x = +n.getAttribute('x'), y = +n.getAttribute('y'), w = +n.getAttribute('width'), hh = +n.getAttribute('height'); d += `M${x} ${y}h${w}v${hh}h${-w}Z`; }
    }
    return (logoPath = new Path2D(d));
  };
  const range = document.createRange();
  function paint(ctx, root, W, H, background, skip) {
    const rr = root.getBoundingClientRect(); if (!rr.width || !rr.height) return;
    const fx = W / rr.width, fy = H / rr.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    const metric = {};
    const text = (node, cs, op) => {
      const txt = node.data; if (!txt.trim()) return;
      const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      ctx.font = font;
      const m = metric[font] || (metric[font] = ctx.measureText('Hg')), asc = m.fontBoundingBoxAscent || parseFloat(cs.fontSize) * 0.8, desc = m.fontBoundingBoxDescent || parseFloat(cs.fontSize) * 0.2;
      const up = cs.textTransform === 'uppercase', low = cs.textTransform === 'lowercase';
      ctx.fillStyle = cs.color; ctx.globalAlpha = op;
      for (let i = 0; i < txt.length; i++) {
        let ch = txt[i]; if (/\s/.test(ch)) continue;
        if (ch >= '\ud800' && ch <= '\udbff' && i + 1 < txt.length) ch += txt[i + 1];
        range.setStart(node, i); range.setEnd(node, i + ch.length);
        const r = range.getClientRects()[0]; if (!r || !r.width) { i += ch.length - 1; continue; }
        const z = r.height / (asc + desc) || 1;
        ctx.setTransform(z * fx, 0, 0, z * fy, (r.left - rr.left) * fx, (r.top - rr.top) * fy);
        ctx.fillText(up ? ch.toUpperCase() : low ? ch.toLowerCase() : ch, 0, asc);
        i += ch.length - 1;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (/underline/.test(cs.textDecorationLine)) {
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) { const z = r.height / (asc + desc) || 1, y = r.top + (asc + desc * 0.45) * z; ctx.fillRect((r.left - rr.left) * fx, (y - rr.top) * fy, r.width * fx, Math.max(1, (parseFloat(cs.fontSize) * z) / 14) * fy); }
      }
    };
    const walk = (el, op) => {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) { text(n, getComputedStyle(el), op); continue; }
        if (n.nodeType !== 1 || skip(n)) continue;
        const cs = getComputedStyle(n);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const o = op * parseFloat(cs.opacity); if (o < 0.01) continue;
        const r = n.getBoundingClientRect();
        if (n.tagName.toLowerCase() === 'svg' && n.querySelector('use[href="#logo"]')) {
          const lp = getLogo(); if (!lp) continue;
          const sc = Math.min(r.width / 827.4, r.height / 82.53), ox = r.left + (r.width - 827.4 * sc) / 2, oy = r.top + (r.height - 82.53 * sc) / 2;
          ctx.globalAlpha = o; ctx.fillStyle = cs.fill && !/currentcolor/i.test(cs.fill) && cs.fill !== 'none' ? cs.fill : cs.color;
          ctx.setTransform(sc * fx, 0, 0, sc * fy, (ox - rr.left) * fx, (oy - rr.top) * fy); ctx.fill(lp); ctx.setTransform(1, 0, 0, 1, 0, 0);
          continue;
        }
        const bg = cs.backgroundColor, ba = /rgba?\(([^)]+)\)/.exec(bg);
        if (ba && (ba[1].split(',')[3] === undefined || parseFloat(ba[1].split(',')[3]) > 0)) { ctx.globalAlpha = o; ctx.fillStyle = bg; ctx.fillRect((r.left - rr.left) * fx, (r.top - rr.top) * fy, r.width * fx, r.height * fy); }
        // Bouton à coins (fond fait de dégradés CSS) : les 8 traits des coins.
        if (n.classList.contains('back')) {
          const kl = parseFloat(cs.getPropertyValue('--kl')) || 7, L = (r.left - rr.left) * fx, T = (r.top - rr.top) * fy, Rr = L + r.width * fx, B = T + r.height * fy, a = kl * fx, b = kl * fy;
          ctx.globalAlpha = o; ctx.fillStyle = '#fff';
          for (const [x, y, w, h] of [[L, T, a, fy], [L, T, fx, b], [Rr - a, T, a, fy], [Rr - fx, T, fx, b], [L, B - fy, a, fy], [L, B - b, fx, b], [Rr - a, B - fy, a, fy], [Rr - fx, B - b, fx, b]]) ctx.fillRect(x, y, w, h);
        }
        walk(n, o);
      }
    };
    walk(root, 1);
    ctx.globalAlpha = 1;
  }

  // ================================================================ Mouvement de la cassette
  // Ce qui bouge entre dans l'image AVANT le filtre : l'effet réagit dessus comme dans TouchDesigner.
  // Tremblement : de brefs sauts horizontaux toutes les 6 s (mêmes instants que l'ancien effet CSS).
  function jitter(t) {
    const f = (t / 6000) % 1;
    if (f >= 0.31 && f < 0.32) return { dx: 1.5, skew: 0 };
    if (f >= 0.67 && f < 0.676) return { dx: -2, skew: 0.4 * Math.PI / 180 };
    if (f >= 0.88 && f < 0.884) return { dx: 1, skew: 0 };
    return null;
  }
  // Bande de tracking : une bande claire qui descend l'écran en 7,5 s.
  function band(ctx, w, h, t) {
    const bh = h * 0.14, y = -h * 0.2 + h * 1.4 * ((t / 7500) % 1);
    const g = ctx.createLinearGradient(0, y, 0, y + bh);
    g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.4, 'rgba(255,255,255,.07)'); g.addColorStop(0.5, 'rgba(255,255,255,.16)'); g.addColorStop(0.6, 'rgba(255,255,255,.07)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, y, w, bh);
  }

  // ================================================================ Mise en place sur une page
  // root : l'écran (élément qui contient le contenu) ; background : son fond ; skip : éléments à ne pas redessiner.
  function start(root, { background, skip, maxW = 1920, maxPx = 1.2e6, minGap = 40, motion = true, params } = {}) {
    if (!root || !window.WebGL2RenderingContext) return null;
    const P = { ...DEFAULTS, ...(params || {}) };
    // Réglages modifiables dans l'adresse, pour essayer : ?ae=Density:0.5,Bend:0.2 (ou ?ae=off pour couper l'effet).
    const q = new URLSearchParams(location.search).get('ae');
    if (q === 'off') return null;
    if (q) for (const kv of q.split(',')) { const [k, v] = kv.split(':'); const key = Object.keys(DEFAULTS).find((x) => x.toLowerCase() === String(k).toLowerCase()); if (key && v !== undefined && isFinite(+v)) P[key] = +v; }
    const out = document.createElement('canvas');
    out.className = 'ae-out'; out.setAttribute('aria-hidden', 'true');
    let eng = null;
    try { eng = makeEngine(out, P); } catch (e) { console.warn('Analog Error : WebGL indisponible', e); eng = null; }
    if (!eng) return null;
    const src = document.createElement('canvas'), ctx = src.getContext('2d');
    // Le contenu (textes, logo…) est redessiné seulement quand il change ; à chaque image on recompose
    // fond + contenu (avec le tremblement) + bande de tracking, puis on filtre.
    const layer = document.createElement('canvas'), lctx = layer.getContext('2d');
    const isSkip = (n) => n === out || (skip && skip(n));
    const moving = motion && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    let dirty = true, until = 0, raf = 0, dead = false, lastT = -1e9, ema = 0, quality = 1, t0 = 0, lastDrop = 0;
    const draw = (t) => {
      raf = 0; if (dead) return;
      if (!root.isConnected) return stop();
      if (t - lastT < minGap) return kick(); // cadence limitée (l'écran d'ouverture ne doit pas ralentir les directs)
      // Appareil qui ne suit pas (images trop espacées) : on calcule l'effet sur moins de points.
      if (moving && lastT > 0) {
        if (!t0) t0 = t;
        ema = ema ? ema * 0.9 + (t - lastT) * 0.1 : t - lastT;
        if (t - t0 > 2500 && t - lastDrop > 2000 && ema > minGap * 4 && quality > 0.25) { quality *= 0.7; lastDrop = t; ema = 0; }
      }
      lastT = t;
      // Résolution de calcul : les vrais pixels de l'écran (comme une image vidéo), plafonnés en largeur et en nombre de points.
      const cw = Math.max(1, root.clientWidth), ch = Math.max(1, root.clientHeight);
      const k = Math.min(window.devicePixelRatio || 1, maxW / cw, Math.sqrt((maxPx * quality) / (cw * ch)));
      const w = Math.max(2, Math.round(cw * k)), h = Math.max(2, Math.round(ch * k));
      if (src.width !== w || src.height !== h) { src.width = w; src.height = h; layer.width = w; layer.height = h; dirty = true; }
      try {
        if (dirty) { paint(lctx, root, w, h, null, isSkip); dirty = false; }
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
        background(ctx, w, h);
        const j = moving ? jitter(t) : null, px = w / cw;
        if (j) ctx.setTransform(1, 0, Math.tan(j.skew), 1, j.dx * px - Math.tan(j.skew) * h / 2, 0);
        ctx.drawImage(layer, 0, 0);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (moving) band(ctx, w, h, t);
        eng.render(src, Math.floor((t / 1000) * 60));
      }
      catch (e) { console.warn('Analog Error', e); return stop(true); }
      if (moving || P.Flicker > 0 || P.Noise > 0 || t < until) kick();
    };
    const kick = () => { if (!raf && !dead) raf = requestAnimationFrame(draw); };
    const touch = (ms = 0) => { dirty = true; if (ms) until = Math.max(until, performance.now() + ms); kick(); };
    const mo = new MutationObserver(() => touch(450));
    mo.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'class'] });
    const ro = new ResizeObserver(() => touch(200)); ro.observe(root);
    const ev = () => touch(50);
    for (const e of ['pointerover', 'pointerout', 'focusin', 'focusout']) root.addEventListener(e, ev);
    root.addEventListener('scroll', ev, true);
    // Éléments animés en CSS (clignotements, apparition) : on redessine tant qu'ils bougent.
    root.addEventListener('animationstart', () => touch(400)); root.addEventListener('animationiteration', () => touch(400)); root.addEventListener('transitionrun', () => touch(400));
    root.addEventListener('animationend', ev); root.addEventListener('transitionend', ev);
    const blink = setInterval(() => { if (root.querySelector('.blink,.vblink')) touch(); }, 250);
    out.addEventListener('webglcontextlost', (e) => { e.preventDefault(); stop(true); });
    root.insertBefore(out, root.firstChild);
    document.documentElement.classList.add('ae-on');
    (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(() => touch(300));
    kick();
    function stop(fallback) {
      if (dead) return; dead = true;
      mo.disconnect(); ro.disconnect(); clearInterval(blink); if (raf) cancelAnimationFrame(raf);
      try { eng.destroy(); } catch (_) {}
      if (fallback) { out.remove(); document.documentElement.classList.remove('ae-on'); }
    }
    return { stop, touch, params: P };
  }

  window.AnalogError = { start, mixHex, radial, DEFAULTS };
})();
