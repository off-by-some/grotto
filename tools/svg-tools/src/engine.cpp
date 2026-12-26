// bayesvec core: bitmap in, SVG out.  C++ for WebAssembly.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <unordered_map>
#include <vector>
using std::vector; using std::min; using std::max;
typedef int32_t i32; typedef float f32; typedef double f64;

#ifdef __wasm__
#define EXPORT(n) extern "C" __attribute__((export_name(n)))
extern "C" __attribute__((import_module("env"), import_name("progress"))) void progress(int stage, double frac);
#else
#define EXPORT(n) extern "C"
static void progress(int, double) {}
#endif

static const f64 EPS = 0.08, SIGMA = 8.0, MAX_MOVE = 2.0, TOL = 0.12, PRICE = 37.0, PER_REGION = 8.0;
static const f64 WT = 64.0, WS = 0.6, BETA = 90.0;
static const int REACH = 2, ITERS = 30;

static int W, H, K;                 // working width, height, region count
static vector<f32> rgb, img;        // working image: sRGB 0-255 and CIELAB
static vector<i32> lab;             // region label per pixel
static std::string svg;

// ------------------------------------------------------------------- colour
static f32 LIN[4097], CBR[16386];
static void init_tables() {
  if (LIN[4096] > 0) return;
  for (int i = 0; i <= 4096; i++) { f64 c = i / 4096.0; LIN[i] = c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4); }
  for (int i = 0; i <= 16385; i++) { f64 q = i / 16384.0; CBR[i] = q > 0.008856 ? cbrt(q) : 7.787 * q + 16.0 / 116; }
}
static inline f32 lin(f32 v) { v = min(max(v, 0.f), 255.f) * (4096.f / 255.f); int i = min((int)v, 4095); return LIN[i] + (v - i) * (LIN[i + 1] - LIN[i]); }
static inline f32 cbr(f32 q) { q *= 16384.f; int i = min((int)q, 16384); return CBR[i] + (q - i) * (CBR[i + 1] - CBR[i]); }
static inline void to_lab(f32 r, f32 g, f32 b, f32 *o) {
  f32 R = lin(r), G = lin(g), B = lin(b);
  f32 x = cbr((0.412453f * R + 0.357580f * G + 0.180423f * B) / 0.950456f);
  f32 y = cbr(0.212671f * R + 0.715160f * G + 0.072169f * B);
  f32 z = cbr((0.019334f * R + 0.119193f * G + 0.950227f * B) / 1.088754f);
  o[0] = 116 * y - 16; o[1] = 500 * (x - y); o[2] = 200 * (y - z);
}

// ----------------------------------------------------------------- resizing
struct Tap { int first, n; vector<f32> w; };
static vector<Tap> taps(int src, int dst) {        // cubic when enlarging, area mean when shrinking
  vector<Tap> t(dst); f64 s = (f64)src / dst;
  for (int i = 0; i < dst; i++) {
    Tap &q = t[i];
    if (s <= 1) {
      f64 c = (i + 0.5) * s - 0.5; int b = (int)floor(c); f64 f = c - b; const f64 A = -0.75;
      f64 w[4]; w[0] = ((A * (f + 1) - 5 * A) * (f + 1) + 8 * A) * (f + 1) - 4 * A;
      w[1] = ((A + 2) * f - (A + 3)) * f * f + 1; f64 g = 1 - f; w[2] = ((A + 2) * g - (A + 3)) * g * g + 1; w[3] = 1 - w[0] - w[1] - w[2];
      q.first = b - 1; q.n = 4; for (f64 v : w) q.w.push_back(v);
    } else {
      f64 a = i * s, b = (i + 1) * s; q.first = (int)floor(a); q.n = min(src, (int)ceil(b - 1e-9)) - q.first;
      for (int j = 0; j < q.n; j++) q.w.push_back((min(b, q.first + j + 1.0) - max(a, (f64)q.first + j)) / s);
    }
  }
  return t;
}
static vector<f32> resize(const vector<f32> &in, int w, int h, int ch, int W2, int H2) {
  vector<f32> tmp((size_t)W2 * h * ch), out((size_t)W2 * H2 * ch); auto tx = taps(w, W2), ty = taps(h, H2);
  for (int y = 0; y < h; y++) for (int x = 0; x < W2; x++) { const Tap &t = tx[x];
    for (int c = 0; c < ch; c++) { f32 s = 0; for (int j = 0; j < t.n; j++) s += t.w[j] * in[((size_t)y * w + min(max(t.first + j, 0), w - 1)) * ch + c]; tmp[((size_t)y * W2 + x) * ch + c] = s; } }
  size_t row = (size_t)W2 * ch;
  for (int y = 0; y < H2; y++) { f32 *o = &out[y * row]; const Tap &t = ty[y];
    for (int j = 0; j < t.n; j++) { const f32 *p = &tmp[min(max(t.first + j, 0), h - 1) * row]; f32 k = t.w[j]; for (size_t i = 0; i < row; i++) o[i] += k * p[i]; } }
  return out;
}

// --------------------------------------------------------------- 1. segment
struct Stat { vector<f32> n, m; };                 // pixel count and mean colour per region
static Stat stats(const vector<f32> &im) {
  if (K == W * H) { Stat r; r.n.assign(K, 1); r.m = im; return r; }          // one region per pixel
  vector<f64> s((size_t)K * 3); Stat r; r.n.assign(K, 0); r.m.resize((size_t)K * 3); vector<i32> n(K);
  for (size_t p = 0; p < lab.size(); p++) { i32 l = lab[p]; n[l]++; for (int c = 0; c < 3; c++) s[(size_t)l * 3 + c] += im[p * 3 + c]; }
  for (i32 i = 0; i < K; i++) { r.n[i] = n[i]; for (int c = 0; c < 3; c++) r.m[(size_t)i * 3 + c] = s[(size_t)i * 3 + c] / max(n[i], 1); }
  return r;
}
struct Edges { vector<i32> a, b, L; };
// Bucket edges by lower id, then fold duplicates with a marker array: O(edges).
static void collapse(Edges &e, i32 k) {
  size_t m = e.a.size(); vector<i32> at(k + 1);
  for (size_t i = 0; i < m; i++) { if (e.a[i] > e.b[i]) std::swap(e.a[i], e.b[i]); at[e.a[i] + 1]++; }
  for (i32 i = 0; i < k; i++) at[i + 1] += at[i];
  vector<i32> b(m), L(m); { vector<i32> pos(at.begin(), at.end() - 1); for (size_t i = 0; i < m; i++) { i32 p = pos[e.a[i]]++; b[p] = e.b[i]; L[p] = e.L[i]; } }
  vector<i32> seen(k, -1); size_t o = 0;
  for (i32 i = 0; i < k; i++) { size_t s = o;
    for (i32 p = at[i]; p < at[i + 1]; p++) { i32 j = b[p], q = seen[j]; if (q >= (i32)s && (size_t)q < o) e.L[q] += L[p]; else { seen[j] = o; e.a[o] = i; e.b[o] = j; e.L[o] = L[p]; o++; } } }
  e.a.resize(o); e.b.resize(o); e.L.resize(o);
}
static Edges adjacency() {
  Edges e; size_t c = 0;
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { size_t p = (size_t)y * W + x; c += (x + 1 < W && lab[p] != lab[p + 1]) + (y + 1 < H && lab[p] != lab[p + W]); }
  e.a.reserve(c); e.b.reserve(c); e.L.assign(c, 1);
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { size_t p = (size_t)y * W + x; i32 l = lab[p];
    if (x + 1 < W && l != lab[p + 1]) { e.a.push_back(min(l, lab[p + 1])); e.b.push_back(max(l, lab[p + 1])); }
    if (y + 1 < H && l != lab[p + W]) { e.a.push_back(min(l, lab[p + W])); e.b.push_back(max(l, lab[p + W])); } }
  if (K < W * H) collapse(e, K);
  return e;
}
// Fuse moves: greedy descent on sum |I-c|^2 + lam (boundary + PER_REGION * regions).
static void merge_regions(const vector<f64> &lams, f64 p0, f64 p1) {
  Edges e = adjacency(); Stat s = stats(img); i32 k = K; vector<i32> total(k); for (i32 i = 0; i < k; i++) total[i] = i;
  vector<i32> best, neu; vector<f32> bg; size_t li = 0;
  for (f64 lam : lams) { progress(1, p0 + (p1 - p0) * li++ / lams.size());
    for (int it = 0; it < 60; it++) {
      best.assign(k, -1); bg.assign(k, 1.f); f32 il = 1 / lam; const f32 *m = s.m.data(), *n = s.n.data();
      for (size_t q = 0; q < e.a.size(); q++) { i32 i = e.a[q], j = e.b[q]; const f32 *u = m + (size_t)i * 3, *v = m + (size_t)j * 3;
        f32 d0 = u[0] - v[0], d1 = u[1] - v[1], d2 = u[2] - v[2];
        f32 g = n[i] * n[j] / (n[i] + n[j]) * (d0 * d0 + d1 * d1 + d2 * d2) * il / (e.L[q] + (f32)PER_REGION);
        if (g < bg[i] || (g == bg[i] && best[i] >= 0 && (j ^ i) < (best[i] ^ i))) { bg[i] = g; best[i] = j; }
        if (g < bg[j] || (g == bg[j] && best[j] >= 0 && (i ^ j) < (best[j] ^ j))) { bg[j] = g; best[j] = i; } }
      neu.assign(k, 0); i32 nk = 0, merged = 0;    // merge mutual best pairs only
      for (i32 i = 0; i < k; i++) { i32 j = best[i]; bool ok = j >= 0 && best[j] == i;
        if (ok && j < i) { i32 r = neu[i] = neu[j]; f32 a = s.n[r], b = s.n[i], t = b / (a + b); s.n[r] = a + b; for (int c = 0; c < 3; c++) s.m[(size_t)r * 3 + c] += t * (s.m[(size_t)i * 3 + c] - s.m[(size_t)r * 3 + c]); merged++; }
        else { i32 r = neu[i] = nk++; s.n[r] = s.n[i]; for (int c = 0; c < 3; c++) s.m[(size_t)r * 3 + c] = s.m[(size_t)i * 3 + c]; } }
      if (!merged) break;
      k = nk; size_t o = 0;
      for (size_t q = 0; q < e.a.size(); q++) { i32 i = neu[e.a[q]], j = neu[e.b[q]]; if (i != j) { e.a[o] = i; e.b[o] = j; e.L[o++] = e.L[q]; } }
      e.a.resize(o); e.b.resize(o); e.L.resize(o); collapse(e, k);
      for (i32 &t : total) t = neu[t];
      if (merged < 0.01 * k) break;
    } }
  for (i32 &l : lab) l = total[l];
  K = k;
}
static vector<f64> geom(f64 a, f64 b, int n) { vector<f64> v(n); for (int i = 0; i < n; i++) v[i] = a * pow(b / a, n > 1 ? (f64)i / (n - 1) : 0); return v; }
// Make every label one 4-connected component, numbered in reading order.
static void relabel() {
  size_t N = lab.size(); vector<i32> par(N);
  auto find = [&](i32 a) { while (par[a] != a) a = par[a] = par[par[a]]; return a; };
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { i32 p = y * W + x; par[p] = p;
    if (x && lab[p - 1] == lab[p]) par[p] = find(p - 1);
    if (y && lab[p - W] == lab[p]) { i32 a = find(p), b = find(p - W); if (a < b) par[b] = a; else par[a] = b; } }
  K = 0; for (size_t p = 0; p < N; p++) { i32 r = find(p); lab[p] = r == (i32)p ? K++ : lab[r]; }
}
static void grow(const vector<f32> &mean) {        // unlabelled pixels join the closest-coloured neighbour
  vector<i32> open; for (size_t p = 0; p < lab.size(); p++) if (lab[p] < 0) open.push_back(p);
  vector<std::pair<i32, i32>> todo;
  while (!open.empty()) { todo.clear(); size_t o = 0;
    for (i32 p : open) { int x = p % W, y = p / W; f32 bd = 1e30f; i32 bl = -1;
      auto tryp = [&](i32 q) { i32 l = lab[q]; if (l < 0) return; f32 d = 0; for (int c = 0; c < 3; c++) { f32 t = img[(size_t)p * 3 + c] - mean[(size_t)l * 3 + c]; d += t * t; } if (d < bd) { bd = d; bl = l; } };
      if (x + 1 < W) tryp(p + 1); if (y + 1 < H) tryp(p + W); if (x) tryp(p - 1); if (y) tryp(p - W);
      if (bl >= 0) todo.push_back({p, bl}); else open[o++] = p; }
    if (todo.empty()) return; open.resize(o); for (auto &t : todo) lab[t.first] = t.second; }
}
// Least error any edge placement could leave at pixel (x, y), using larger regions only.
static f32 unexplained(int x, int y, const vector<f32> &mean, const vector<f32> &size) {
  i32 me = lab[(size_t)y * W + x], ids[21]; int n = 0;
  for (int dy = -REACH; dy <= REACH; dy++) for (int dx = -REACH; dx <= REACH; dx++) { int yy = y + dy, xx = x + dx;
    if (dy * dy + dx * dx > REACH * REACH || yy < 0 || yy >= H || xx < 0 || xx >= W) continue;
    i32 l = lab[(size_t)yy * W + xx]; if (l == me || size[l] <= size[me]) continue;
    int i = 0; while (i < n && ids[i] != l) i++; if (i == n) ids[n++] = l; }
  const f32 *v = &rgb[((size_t)y * W + x) * 3]; const f32 *p = &img[((size_t)y * W + x) * 3]; f32 best = 1e6f, q[3];
  for (int i = 0; i < n; i++) for (int j = i; j < n; j++) { if (j == i && n > 1) continue;   // pairs include their end points
    const f32 *a = &mean[(size_t)ids[i] * 3], *b = &mean[(size_t)ids[j] * 3]; f32 num = 0, den = 0;
    for (int c = 0; c < 3; c++) { f32 d = b[c] - a[c]; num += (v[c] - a[c]) * d; den += d * d; }
    f32 t = den > 0 ? min(max(num / den, 0.f), 1.f) : 0; to_lab(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2]), q);
    f32 e = (p[0] - q[0]) * (p[0] - q[0]) + (p[1] - q[1]) * (p[1] - q[1]) + (p[2] - q[2]) * (p[2] - q[2]); if (e < best) best = e; }
  return best;
}
// A thin region survives only if "it is just a blended edge" costs more than the shape does.
static void dissolve_blends(f64 lam) {
  for (int it = 0; it < 4; it++) {
    Stat s = stats(img), c = stats(rgb); vector<f32> per(K);
    { Edges e = adjacency(); for (size_t q = 0; q < e.a.size(); q++) { per[e.a[q]] += e.L[q]; per[e.b[q]] += e.L[q]; } }
    vector<uint8_t> thin(K), kill(K); bool any = false; vector<f64> gain(K);
    for (i32 i = 0; i < K; i++) any |= thin[i] = 2 * s.n[i] / max(per[i], 1.f) < 2 * REACH;
    if (!any) break;
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { size_t p = (size_t)y * W + x; i32 l = lab[p]; if (!thin[l]) continue;
      f32 e1 = 0; for (int k = 0; k < 3; k++) { f32 d = img[p * 3 + k] - s.m[(size_t)l * 3 + k]; e1 += d * d; } gain[l] += unexplained(x, y, c.m, c.n) - e1; }
    i32 big = 0; for (i32 i = 1; i < K; i++) if (s.n[i] > s.n[big]) big = i;
    any = false; for (i32 i = 0; i < K; i++) if (i != big && thin[i] && gain[i] <= lam * (per[i] / 2 + PER_REGION)) any = kill[i] = 1;
    if (!any) break;
    for (i32 &l : lab) if (kill[l]) l = -1;
    grow(s.m); relabel();
  }
}
// Swap moves: boundary pixels move to the neighbour with least colour error + local boundary.
struct Ink { f32 lab[3], rgb[3]; int alpha; };     // one palette colour
static vector<Ink> inks;                           // empty: unlimited colours
static vector<uint8_t> own;                        // palette entry of each region; inks.size() marks see-through areas
static void group_by_ink();
static void refine_labels(bool limited = false) {
  static const int HW[9] = {1, 2, 3, 4, 4, 4, 3, 2, 1}; vector<uint8_t> dirty(lab.size(), 1); Stat s; vector<std::pair<i32, i32>> ch;
  for (int pass = 0; pass < 25; pass++) { progress(1, 0.8 + 0.1 * pass / 25);
    if (pass % 5 == 0 && !(limited && pass)) { s = stats(img); std::fill(dirty.begin(), dirty.end(), 1);
      if (limited) for (i32 i = 0; i < K; i++) if (own[i] < inks.size()) memcpy(&s.m[(size_t)i * 3], inks[own[i]].lab, 12); }
    ch.clear();
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { size_t p = (size_t)y * W + x; if (!dirty[p]) continue; dirty[p] = 0; i32 l0 = lab[p], cand[5] = {l0}; int n = 1;
      auto add = [&](i32 l) { for (int i = 0; i < n; i++) if (cand[i] == l) return; cand[n++] = l; };
      if (x + 1 < W) add(lab[p + 1]); if (y + 1 < H) add(lab[p + W]); if (x) add(lab[p - 1]); if (y) add(lab[p - W]);
      if (n == 1) continue;
      int same[5] = {0}, tot = 0;
      for (int v = max(0, y - 4); v <= min(H - 1, y + 4); v++) { int r = HW[v - y + 4], u0 = max(0, x - r), u1 = min(W - 1, x + r); tot += u1 - u0 + 1; const i32 *q = &lab[(size_t)v * W];
        for (int i = 0; i < n; i++) { int t = 0; for (int u = u0; u <= u1; u++) t += q[u] == cand[i]; same[i] += t; } }
      f32 best = 1e30f, beta = BETA; i32 bl = l0;
      // Palette colours lie far apart, so the border price grows with their contrast.
      if (limited) for (int i = 1; i < n; i++) { f32 q = 0; for (int c = 0; c < 3; c++) { f32 t = s.m[(size_t)cand[i] * 3 + c] - s.m[(size_t)l0 * 3 + c]; q += t * t; } beta = max(beta, 0.2f * q); }
      for (int i = 0; i < n; i++) { f32 d = beta * (1.f - (f32)same[i] / tot); for (int c = 0; c < 3; c++) { f32 t = img[p * 3 + c] - s.m[(size_t)cand[i] * 3 + c]; d += t * t; } if (d < best) { best = d; bl = cand[i]; } }
      if (bl != l0) ch.push_back({(i32)p, bl}); }
    for (auto &c : ch) { lab[c.first] = c.second; int x = c.first % W, y = c.first / W; for (int v = max(0, y - 4); v <= min(H - 1, y + 4); v++) memset(&dirty[(size_t)v * W + max(0, x - 4)], 1, min(W - 1, x + 4) - max(0, x - 4) + 1); }
    if (ch.size() < 50) break;
  }
  if (limited) group_by_ink(); else relabel();
}
// Join neighbours that share a palette colour; every label is again one connected shape.
static void group_by_ink() {
  vector<uint8_t> px(lab.size()); for (size_t p = 0; p < px.size(); p++) lab[p] = px[p] = own[lab[p]];
  relabel(); own.resize(K); for (size_t p = 0; p < px.size(); p++) own[lab[p]] = px[p];
}
// Restrict the picture to the palette: nearest colour per region, then swap moves, then
// recolour moves that take a neighbour's colour when the border saved is worth the extra error.
static void limit_colors(f64 lam, const vector<uint8_t> &clear) {
  int n = inks.size(); Stat s = stats(img); own.assign(K, n);
  auto cost = [&](i32 i, int k) { f32 d = 0; for (int c = 0; c < 3; c++) { f32 t = s.m[(size_t)i * 3 + c] - inks[k].lab[c]; d += t * t; } return d; };
  for (i32 i = 0; i < K; i++) if (clear.empty() || !clear[i]) { f32 b = 1e30f; for (int k = 0; k < n; k++) { f32 d = cost(i, k); if (d < b) { b = d; own[i] = k; } } }
  group_by_ink(); refine_labels(true);
  for (int it = 0; it < 40; it++) {
    s = stats(img); Edges e = adjacency(); vector<f32> len((size_t)K * n), best(K, 1.f); vector<uint8_t> to(K), wait(K);
    for (size_t q = 0; q < e.a.size(); q++) { i32 i = e.a[q], j = e.b[q]; if (own[j] < n) len[(size_t)i * n + own[j]] += e.L[q]; if (own[i] < n) len[(size_t)j * n + own[i]] += e.L[q]; }
    for (i32 i = 0; i < K; i++) if (own[i] < n) for (int k = 0; k < n; k++) { f32 l = len[(size_t)i * n + k]; if (!l || k == own[i]) continue;
      f32 g = s.n[i] * (cost(i, k) - cost(i, own[i])) / (lam * (l + PER_REGION)); if (g < best[i]) { best[i] = g; to[i] = k; } }
    for (size_t q = 0; q < e.a.size(); q++) { i32 i = e.a[q], j = e.b[q]; if (best[i] < 1 && best[j] < 1) wait[best[i] <= best[j] ? j : i] = 1; }   // never move two neighbours at once
    bool any = false; for (i32 i = 0; i < K; i++) if (best[i] < 1 && !wait[i]) { own[i] = to[i]; any = true; }
    if (!any) break;
    group_by_ink();
  }
}
static void segment(f64 lam) {
  size_t N = (size_t)W * H; lab.resize(N); for (size_t i = 0; i < N; i++) lab[i] = i; K = N;
  merge_regions(geom(lam / 4096, lam / 8, 10), 0, 0.55); dissolve_blends(lam);
  merge_regions(geom(lam / 6, lam, 6), 0.65, 0.7); dissolve_blends(lam);
  refine_labels(); dissolve_blends(lam); merge_regions({lam}, 0.95, 1); relabel();
}

// -------------------------------------------------------------- 2. topology
struct P2 { f64 x, y; };
static P2 operator+(P2 a, P2 b) { return {a.x + b.x, a.y + b.y}; }
static P2 operator-(P2 a, P2 b) { return {a.x - b.x, a.y - b.y}; }
static P2 operator*(P2 a, f64 s) { return {a.x * s, a.y * s}; }
static f64 dot(P2 a, P2 b) { return a.x * b.x + a.y * b.y; }
static P2 unit(P2 a) { return a * (1 / (hypot(a.x, a.y) + 1e-12)); }
struct Arc { i32 l, r; bool closed; vector<i32> v; };
struct Edge { i32 i, j, l, r; };
static vector<Arc> arcs; static vector<P2> V, fre; static vector<Edge> E; static vector<i32> T;
static void planar_map() {
  arcs.clear(); V.clear(); E.clear(); T.clear(); int cw = W + 1, chh = H + 1; vector<uint8_t> c((size_t)cw * chh);   // bit0 crack right, bit1 crack down, bit2 node
  auto L = [&](int x, int y) { return x < 0 || y < 0 || x >= W || y >= H ? -1 : lab[(size_t)y * W + x]; };
  auto at = [&](int x, int y) -> uint8_t & { return c[(size_t)y * cw + x]; };
  for (int y = 0; y < chh; y++) for (int x = 0; x < cw; x++) { if (x < W && L(x, y - 1) != L(x, y)) at(x, y) |= 1; if (y < H && L(x - 1, y) != L(x, y)) at(x, y) |= 2; }
  for (int y = 0; y < chh; y++) for (int x = 0; x < cw; x++) { int d = (at(x, y) & 1) + (at(x, y) >> 1 & 1) + (x ? at(x - 1, y) & 1 : 0) + (y ? at(x, y - 1) >> 1 & 1 : 0); if (d >= 3 || ((x == 0 || x == W) && (y == 0 || y == H))) at(x, y) |= 4; }
  static const int DX[4] = {1, 0, -1, 0}, DY[4] = {0, 1, 0, -1};
  auto take = [&](int x, int y, int d) { uint8_t *q; int b;
    if (d == 0) { if (x >= W) return false; q = &at(x, y); b = 1; } else if (d == 1) { if (y >= H) return false; q = &at(x, y); b = 2; }
    else if (d == 2) { if (!x) return false; q = &at(x - 1, y); b = 1; } else { if (!y) return false; q = &at(x, y - 1); b = 2; }
    if (!(*q & b)) return false; *q &= ~b; return true; };
  std::unordered_map<i32, i32> nid; auto node = [&](int x, int y) { auto r = nid.emplace(y * cw + x, (i32)V.size()); if (r.second) V.push_back({(f64)x, (f64)y}); return r.first->second; };
  vector<std::pair<int, int>> p;
  for (int loops = 0; loops < 2; loops++) for (int y0 = 0; y0 < chh; y0++) for (int x0 = 0; x0 < cw; x0++) { if (!(at(x0, y0) & (loops ? 3 : 4))) continue;
    for (int d0 = 0; d0 < 4; d0++) { if (!take(x0, y0, d0)) continue; Arc a; a.closed = loops;
      if (d0 == 0) { a.l = L(x0, y0 - 1); a.r = L(x0, y0); } else if (d0 == 1) { a.l = L(x0, y0); a.r = L(x0 - 1, y0); }
      else if (d0 == 2) { a.l = L(x0 - 1, y0); a.r = L(x0 - 1, y0 - 1); } else { a.l = L(x0 - 1, y0 - 1); a.r = L(x0, y0 - 1); }
      int x = x0 + DX[d0], y = y0 + DY[d0]; p.clear(); p.push_back({x0, y0}); p.push_back({x, y});
      while (!(at(x, y) & 4) && !(x == x0 && y == y0)) { int d = 0; while (d < 4 && !take(x, y, d)) d++; if (d == 4) break; x += DX[d]; y += DY[d]; p.push_back({x, y}); }
      int m = p.size() - 1; auto mid = [&](int i) { V.push_back({(p[i].first + p[i + 1].first) / 2.0, (p[i].second + p[i + 1].second) / 2.0}); a.v.push_back(V.size() - 1); };
      if (a.l < 0 || a.r < 0) { a.closed = false; i32 s = node(x0, y0); a.v = {s, node(x, y)}; }
      else if (loops) { for (int i = 0; i < m; i += m >= 12 ? 2 : 1) mid(i); a.v.push_back(a.v[0]); }
      else { i32 s = node(x0, y0), t = node(x, y); a.v.push_back(s); if (m >= 5) for (int i = 1; i < m - 1; i += 2) mid(i); else if (m >= 3) mid(m / 2); a.v.push_back(t); }
      arcs.push_back(std::move(a)); } }
  fre.resize(V.size()); for (size_t i = 0; i < V.size(); i++) fre[i] = {V[i].x == 0 || V[i].x == W ? 0. : 1., V[i].y == 0 || V[i].y == H ? 0. : 1.};
  for (auto &a : arcs) { size_t n = a.v.size(); for (size_t i = 0; i + 1 < n; i++) E.push_back({a.v[i], a.v[i + 1], a.l, a.r}); if (a.l < 0 || a.r < 0) continue;
    for (size_t i = 0; i + 2 < n; i++) T.insert(T.end(), {a.v[i], a.v[i + 1], a.v[i + 2]}); if (a.closed) T.insert(T.end(), {a.v[n - 2], a.v[0], a.v[1]}); }
}

// ------------------------------------------- 3. differentiable rasterization
static vector<f32> R, res; static f64 psf; static vector<f64> C;
static inline f64 fl(f64 v) { return __builtin_floor(v); }
// Visit every pixel an edge crosses: f(t0, t1, x_mid, px, py).
template <class F> static inline void walk(P2 a, P2 b, F f) {
  f64 dx = b.x - a.x, dy = b.y - a.y, t = 0, ix = dx != 0 ? 1 / dx : 0, iy = dy != 0 ? 1 / dy : 0; const f64 e = 1e-10;
  for (int n = 0; t < 1 && n < 100000; n++) { f64 x = a.x + t * dx, y = a.y + t * dy, t1 = 1;
    if (dx > 0) t1 = min(t1, (fl(x + e) + 1 - a.x) * ix); else if (dx < 0) t1 = min(t1, (-fl(-(x - e)) - 1 - a.x) * ix);
    if (dy > 0) t1 = min(t1, (fl(y + e) + 1 - a.y) * iy); else if (dy < 0) t1 = min(t1, (-fl(-(y - e)) - 1 - a.y) * iy);
    t1 = max(t1, t + 1e-9); f64 tm = 0.5 * (t + t1), xm = a.x + tm * dx; f(t, t1, xm, (int)fl(xm), (int)fl(a.y + tm * dy)); t = t1; }
}
// Exact area coverage: each edge deposits its colour step, a running sum fills the rows.
static void rasterize(const vector<P2> &V, const vector<Edge> &E) {
  std::fill(R.begin(), R.end(), 0.f);
  for (const Edge &e : E) { P2 a = V[e.i], b = V[e.j]; if (a.y == b.y) continue; f64 dc[3], dy = b.y - a.y; for (int c = 0; c < 3; c++) dc[c] = (e.l >= 0 ? C[(size_t)e.l * 3 + c] : 0) - (e.r >= 0 ? C[(size_t)e.r * 3 + c] : 0);
    walk(a, b, [&](f64 t0, f64 t1, f64 xm, int px, int py) { if (py < 0 || py >= H || px >= W) return; f64 cv = (t1 - t0) * dy, fr = 1;
      if (px < 0) px = 0; else fr = 1 - (xm - px); f32 *o = &R[((size_t)py * W + px) * 3];
      for (int c = 0; c < 3; c++) { o[c] += dc[c] * cv * fr; if (px + 1 < W) o[c + 3] += dc[c] * cv * (1 - fr); } }); }
  for (int y = 0; y < H; y++) { f64 s0 = 0, s1 = 0, s2 = 0; f32 *o = &R[(size_t)y * W * 3]; for (int x = 0; x < W; x++, o += 3) { o[0] = s0 += o[0]; o[1] = s1 += o[1]; o[2] = s2 += o[2]; } }
}
// Gaussian with half-sample reflection; symmetric, so also its own adjoint.
// Rows pass through a small ring buffer, so it stays in cache and works in place.
static void blur(const vector<f32> &in, vector<f32> &out) {
  if (psf < 0.2) { if (&in != &out) memcpy(out.data(), in.data(), in.size() * 4); return; }
  int r = ((int)lround(psf * 8 + 1) | 1) / 2; vector<f32> k(r + 1); f64 s = 0; for (int i = 0; i <= r; i++) k[i] = exp(-0.5 * i * i / (psf * psf));
  while (r > 1 && k[r] < 1e-3f) r--; for (int i = 0; i <= r; i++) s += i ? 2 * k[i] : k[i]; for (f32 &v : k) v /= s;
  auto ref = [](int i, int n) { while (i < 0 || i >= n) i = i < 0 ? -1 - i : 2 * n - 1 - i; return i; };
  size_t row = (size_t)W * 3; int R1 = 2 * r + 1; vector<f32> line(row + 6 * r), ring(row * R1); int have = 0;
  for (int y = 0; y < H; y++) {
    for (; have < H && have <= y + r; have++) { const f32 *p = &in[have * row]; memcpy(&line[r * 3], p, row * 4);
      for (int i = 0; i < r; i++) for (int c = 0; c < 3; c++) { line[(r - 1 - i) * 3 + c] = p[ref(-1 - i, W) * 3 + c]; line[(r + W + i) * 3 + c] = p[ref(W + i, W) * 3 + c]; }
      f32 *__restrict o = &ring[(have % R1) * row]; const f32 *m = &line[r * 3]; f32 q = k[0]; for (size_t i = 0; i < row; i++) o[i] = q * m[i];
      for (int j = 1; j <= r; j++) { const f32 *u = m - 3 * j, *v = m + 3 * j; q = k[j]; for (size_t i = 0; i < row; i++) o[i] += q * (u[i] + v[i]); } }
    f32 *__restrict a = &out[y * row]; const f32 *m = &ring[(y % R1) * row]; f32 q = k[0]; for (size_t i = 0; i < row; i++) a[i] = q * m[i];
    for (int j = 1; j <= r; j++) { const f32 *u = &ring[(ref(y - j, H) % R1) * row], *v = &ring[(ref(y + j, H) % R1) * row]; q = k[j]; for (size_t i = 0; i < row; i++) a[i] += q * (u[i] + v[i]); } }
}
static bool adj;                                    // res already holds the adjoint (blurred) residual
static void adjoint() { if (!adj) blur(res, res); adj = true; }
static f64 residual() { adj = false; blur(R, res); f64 s = 0; for (int y = 0; y < H; y++) { f32 q = 0; size_t a = (size_t)y * W * 3; for (size_t i = a; i < a + W * 3; i++) { res[i] -= rgb[i]; q += res[i] * res[i]; } s += q; } return s; }
static void estimate_psf(const vector<P2> &V, const vector<Edge> &E, bool all) {  // maximum-likelihood blur radius
  rasterize(V, E); int c = lround(psf * 5), lo = all ? 0 : max(0, c - 1), hi = all ? 8 : min(8, c + 1), at = lo; f64 b = 1e300;
  for (int i = lo; i <= hi; i++) { psf = i * 0.2; f64 e = residual(); if (e < b) { b = e; at = i; } } psf = at * 0.2; }
static f64 value_grad(const vector<P2> &X, vector<P2> &G) {
  rasterize(X, E); f64 J = 0.5 * residual() / (SIGMA * SIGMA); adjoint(); std::fill(G.begin(), G.end(), P2{0, 0}); const f64 is = 1 / (SIGMA * SIGMA);
  for (const Edge &e : E) { if (e.l < 0 || e.r < 0) continue; P2 p = X[e.i], q = X[e.j]; f64 a = 0, b = 0, d[3]; for (int c = 0; c < 3; c++) d[c] = C[(size_t)e.l * 3 + c] - C[(size_t)e.r * 3 + c];
    walk(p, q, [&](f64 t0, f64 t1, f64, int px, int py) { if (px < 0 || px >= W || py < 0 || py >= H) return; const f32 *r = &res[((size_t)py * W + px) * 3]; f64 v = (r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) * (t1 - t0), tm = 0.5 * (t0 + t1); a += v * (1 - tm); b += v * tm; });
    f64 dx = (q.x - p.x) * is, dy = (q.y - p.y) * is; G[e.i].x -= a * dy; G[e.i].y += a * dx; G[e.j].x -= b * dy; G[e.j].y += b * dx; }
  for (size_t q = 0; q < T.size(); q += 3) { i32 i = T[q], j = T[q + 1], k = T[q + 2]; P2 a = X[j] - X[i], b = X[k] - X[j]; f64 la = sqrt(dot(a, a) + 1e-4), lb = sqrt(dot(b, b) + 1e-4); P2 u = a * (1 / la), v = b * (1 / lb), d = v - u;
    f64 f = sqrt(dot(d, d) + EPS * EPS); J += WT * (f - EPS) + WS * (la - lb) * (la - lb); P2 g = d * (WT / f); f64 s = 2 * WS * (la - lb); P2 A = (g - u * dot(g, u)) * (-1 / la) + u * s, B = (g - v * dot(g, v)) * (1 / lb) - v * s;
    G[i] = G[i] - A; G[j] = G[j] + A - B; G[k] = G[k] + B; }
  for (size_t i = 0; i < G.size(); i++) { G[i].x *= fre[i].x; G[i].y *= fre[i].y; }
  return J;
}
// Exact integral of the residual over every region: closed-form colour step.
static vector<f64> areas;
static void update_colors(const vector<P2> &V, const vector<Edge> &E) {
  adjoint(); vector<f64> g((size_t)K * 3); areas.assign(K, 0); vector<f32> &F = R;   // F: row prefix sums, exclusive
  for (int y = 0; y < H; y++) { f64 s[3] = {0, 0, 0}; size_t a = (size_t)y * W * 3; for (int x = 0; x < W; x++, a += 3) for (int c = 0; c < 3; c++) { F[a + c] = s[c]; s[c] += res[a + c]; } }
  for (const Edge &e : E) { P2 p = V[e.i], q = V[e.j]; if (p.y == q.y) continue; f64 dy = q.y - p.y, A = 0, S[3] = {0, 0, 0};
    walk(p, q, [&](f64 t0, f64 t1, f64 xm, int px, int py) { if (py < 0 || py >= H) return; px = min(max(px, 0), W - 1); f64 d = (t1 - t0) * dy; size_t o = ((size_t)py * W + px) * 3; A += xm * d; for (int c = 0; c < 3; c++) S[c] += (F[o + c] + (xm - px) * res[o + c]) * d; });
    if (e.l >= 0) { areas[e.l] -= A; for (int c = 0; c < 3; c++) g[(size_t)e.l * 3 + c] -= S[c]; } if (e.r >= 0) { areas[e.r] += A; for (int c = 0; c < 3; c++) g[(size_t)e.r * 3 + c] += S[c]; } }
  for (i32 i = 0; i < K; i++) for (int c = 0; c < 3; c++) { f64 &v = C[(size_t)i * 3 + c]; v = min(max(v - g[(size_t)i * 3 + c] / max(areas[i], 1.0), 0.), 255.); }
}
static f64 vdot(const vector<P2> &a, const vector<P2> &b) { f64 s = 0; for (size_t i = 0; i < a.size(); i++) s += a[i].x * b[i].x + a[i].y * b[i].y; return s; }
// Polak-Ribiere conjugate gradients with a Newton (secant) line search.
static void optimize(int iters) {
  size_t n = V.size(); vector<P2> V0 = V, g(n), gn(n), z(n), zn(n), d(n), Vn(n); vector<f64> M(n); vector<f32> mag(2 * n);
  rasterize(V, E); residual(); for (int i = 0; i < 4; i++) { update_colors(V, E); rasterize(V, E); residual(); } estimate_psf(V, E, true);
  auto pre = [&] { std::fill(M.begin(), M.end(), 4 * WT + 4 * WS); for (const Edge &e : E) { if (e.l < 0 || e.r < 0) continue; f64 s = 0; for (int c = 0; c < 3; c++) { f64 q = C[(size_t)e.l * 3 + c] - C[(size_t)e.r * 3 + c]; s += q * q; } P2 q = V[e.i] - V[e.j]; s *= 0.5 * hypot(q.x, q.y) / (SIGMA * SIGMA); M[e.i] += s; M[e.j] += s; } for (f64 &m : M) m = 1 / m; };
  auto scale = [&](vector<P2> &o, const vector<P2> &a, f64 s) { for (size_t i = 0; i < n; i++) o[i] = a[i] * s; }; auto apply = [&](vector<P2> &o, const vector<P2> &a) { for (size_t i = 0; i < n; i++) o[i] = a[i] * M[i]; };
  pre(); f64 J = value_grad(V, g); apply(z, g); scale(d, z, -1); f64 gz = vdot(g, z), alpha = 0.5;
  auto cl = [](f64 v, f64 m) { return min(max(v, -m), m); };
  for (int it = 1; it <= iters; it++) { progress(2, (f64)it / iters); f64 slope = vdot(g, d); if (slope >= 0) { scale(d, z, -1); slope = -gz; }
    for (size_t i = 0; i < n; i++) { mag[2 * i] = fabs(d[i].x); mag[2 * i + 1] = fabs(d[i].y); } size_t q = (size_t)(0.999 * (2 * n - 1)); std::nth_element(mag.begin(), mag.begin() + q, mag.end());
    f64 step = min(alpha, 0.35 / max((f64)mag[q], 1e-12)), nw = 0, Jn = 0; bool ok = false;
    for (int t = 0; t < 6; t++) { for (size_t i = 0; i < n; i++) { Vn[i].x = V0[i].x + cl(V[i].x + cl(step * d[i].x, 0.5) - V0[i].x, MAX_MOVE); Vn[i].y = V0[i].y + cl(V[i].y + cl(step * d[i].y, 0.5) - V0[i].y, MAX_MOVE); }
      Jn = value_grad(Vn, gn); f64 sn = vdot(gn, d); nw = sn > slope ? step * slope / (slope - sn) : 2 * step; if (Jn <= J) { ok = true; break; } step = min(max(nw, 0.1 * step), 0.5 * step); }
    if (!ok) { scale(d, z, -1); alpha = step; if (step < 1e-4) break; continue; }
    alpha = min(max(nw, 0.25 * step), 3 * step); std::swap(V, Vn); J = Jn;
    if (it % 5 == 0) { update_colors(V, E); if (it % 10 == 0) estimate_psf(V, E, false); if (it == iters) break; pre(); J = value_grad(V, g); apply(z, g); scale(d, z, -1); gz = vdot(g, z); }
    else { apply(zn, gn); f64 b = max(0., (vdot(gn, zn) - vdot(g, zn)) / gz); std::swap(g, gn); std::swap(z, zn); gz = vdot(g, z); for (size_t i = 0; i < n; i++) d[i] = d[i] * b - z[i]; } }
}

// ---------------------------------------------------------------- 4. curves
struct Bez { P2 p[4]; };
static f64 fit_one(const P2 *P, int n, P2 t1, P2 t2, Bez &B, int &at) {
  static vector<f64> u; u.assign(n, 0); for (int i = 1; i < n; i++) { P2 d = P[i] - P[i - 1]; u[i] = u[i - 1] + sqrt(dot(d, d)); } f64 L = u[n - 1]; P2 ch = P[n - 1] - P[0]; f64 cl = sqrt(dot(ch, ch)); B.p[0] = P[0]; B.p[3] = P[n - 1]; at = n / 2;
  if (n == 2 || L < 1e-9) { B.p[1] = P[0] + t1 * (cl / 3); B.p[2] = P[n - 1] + t2 * (cl / 3); return 0; }
  for (f64 &v : u) v /= L; f64 err = 0;
  for (int it = 0; it < 6; it++) { f64 a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0, tt = dot(t1, t2);
    for (int i = 0; i < n; i++) { f64 s = u[i], v = 1 - s, q1 = 3 * s * v * v, q2 = 3 * s * s * v; P2 r = P[i] - (P[0] * (v * v * v + q1) + P[n - 1] * (s * s * s + q2)); a11 += q1 * q1; a22 += q2 * q2; a12 += q1 * q2 * tt; b1 += q1 * dot(r, t1); b2 += q2 * dot(r, t2); }
    f64 det = a11 * a22 - a12 * a12, a = 0, b = 0; if (fabs(det) > 1e-12 * a11 * a22) { a = (b1 * a22 - b2 * a12) / det; b = (b2 * a11 - b1 * a12) / det; }
    if (!(a > 0.02 * L && a < 1.2 * L && b > 0.02 * L && b < 1.2 * L)) a = b = L / 3;
    B.p[1] = P[0] + t1 * a; B.p[2] = P[n - 1] + t2 * b; err = 0; at = n / 2;
    for (int i = 1; i < n - 1; i++) { f64 s = u[i], v = 1 - s; const P2 *p = B.p; P2 q = p[0] * (v * v * v) + p[1] * (3 * s * v * v) + p[2] * (3 * s * s * v) + p[3] * (s * s * s), d1 = ((p[1] - p[0]) * (v * v) + (p[2] - p[1]) * (2 * s * v) + (p[3] - p[2]) * (s * s)) * 3., d2 = ((p[2] - p[1] * 2. + p[0]) * v + (p[3] - p[2] * 2. + p[1]) * s) * 6., r = q - P[i];
      f64 e = dot(r, r); if (e > err) { err = e; at = i; } f64 den = dot(d1, d1) + dot(r, d2); if (fabs(den) > 1e-12) u[i] = min(max(s - dot(r, d1) / den, 0.), 1.); } }
  return sqrt(err);
}
static void fit_smooth(const P2 *P, int n, P2 a, P2 b, f64 tol, vector<Bez> &out) {
  Bez B; int at; f64 e = fit_one(P, n, a, b, B, at); if (e <= tol || n <= 3) { out.push_back(B); return; }
  int i = min(max(at, 1), n - 2); P2 t = unit(P[min(i + 2, n - 1)] - P[max(i - 2, 0)]); fit_smooth(P, i + 1, a, t * -1., tol, out); fit_smooth(P + i, n - i, t, b, tol, out);
}
static vector<int> corners(const vector<P2> &P, bool closed) {
  int n = P.size(); vector<f64> a(n); const f64 ang = 52 * M_PI / 180;
  for (int i = 0; i < n; i++) { if (!closed && (i == 0 || i == n - 1)) continue; P2 d[2];
    for (int s = 0; s < 2; s++) { f64 acc = 0; int j = i; for (int q = 0; q < n; q++) { int k = j + (s ? 1 : -1); if (closed) k = (k + n - 1) % (n - 1); else if (k < 0 || k > n - 1) break; P2 e = P[k] - P[j]; acc += sqrt(dot(e, e)); j = k; if (acc >= 3.5) break; } d[s] = P[j] - P[i]; }
    a[i] = acos(min(max(-dot(d[0], d[1]) / (sqrt(dot(d[0], d[0]) * dot(d[1], d[1])) + 1e-12), -1.), 1.)); }
  vector<int> r; for (int i = 0; i < n; i++) { if (a[i] <= ang || (closed && i == n - 1)) continue; f64 m = 0; for (int s : {-2, -1, 1, 2}) m = max(m, a[closed ? (i + s + 2 * (n - 1)) % (n - 1) : min(max(i + s, 0), n - 1)]); if (a[i] >= m && !(r.size() && i - r.back() <= 2)) r.push_back(i); }
  return r;
}
static vector<vector<Bez>> curves;
static void fit_curves(f64 tol) {
  curves.assign(arcs.size(), {}); vector<P2> P;
  for (size_t q = 0; q < arcs.size(); q++) { Arc &a = arcs[q]; P.clear(); for (i32 v : a.v) P.push_back(V[v]); int n = P.size(); auto &out = curves[q]; if (n == 2) { out.push_back({{P[0], P[0], P[1], P[1]}}); continue; }
    vector<int> cs = corners(P, a.closed); bool ends = true; P2 f, l;
    if (a.closed) { if (cs.size()) { int c0 = cs[0]; vector<P2> r(P.begin() + c0, P.end() - 1); r.insert(r.end(), P.begin(), P.begin() + c0 + 1); P = r; for (int &c : cs) c -= c0; cs.erase(cs.begin()); ends = false; } else { f = unit(P[1] - P[n - 2]); l = f * -1.; } }
    else { f = unit(P[min(2, n - 1)] - P[0]); l = unit(P[max(n - 3, 0)] - P[n - 1]); }
    n = P.size(); cs.insert(cs.begin(), 0); cs.push_back(n - 1);
    for (size_t i = 0; i + 1 < cs.size(); i++) { int s = cs[i], e = cs[i + 1]; if (e <= s) continue; fit_smooth(&P[s], e - s + 1, s == 0 && ends ? f : unit(P[s + 1] - P[s]), e == n - 1 && ends ? l : unit(P[e - 1] - P[e]), tol, out); } }
}
static void flatten(vector<P2> &fV, vector<Edge> &fE) {
  for (size_t q = 0; q < arcs.size(); q++) for (Bez &b : curves[q]) { i32 o = fV.size(); for (int i = 0; i <= 8; i++) { f64 s = i / 8., v = 1 - s; fV.push_back(b.p[0] * (v * v * v) + b.p[1] * (3 * s * v * v) + b.p[2] * (3 * s * s * v) + b.p[3] * (s * s * s)); if (i) fE.push_back({o + i - 1, o + i, arcs[q].l, arcs[q].r}); } }
}

// --------------------------------------------------------------- 5. shading, SVG
struct Shade { bool on = false; f64 x0, y0, x1, y1; int a[3], b[3]; };
static vector<Shade> fit_shading() {
  struct A { f64 n = 0, x = 0, y = 0, c[3] = {0}, xx = 1, xy = 0, yy = 1, bx[3] = {0}, by[3] = {0}, ax = 0, ay = 0, s[3] = {0}, lo = 1e300, hi = -1e300, el = 0, ef = 0; bool keep = false; }; vector<A> r(K); size_t N = lab.size(); vector<uint8_t> in(N, 1), ok(N);
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { size_t p = (size_t)y * W + x; if (x + 1 < W && lab[p] != lab[p + 1]) in[p] = in[p + 1] = 0; if (y + 1 < H && lab[p] != lab[p + W]) in[p] = in[p + W] = 0; }
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { bool o = true; for (int v = max(0, y - 1); v <= min(H - 1, y + 1) && o; v++) for (int u = max(0, x - 1); u <= min(W - 1, x + 1); u++) if (!in[(size_t)v * W + u]) { o = false; break; } ok[(size_t)y * W + x] = o; }
#define EACH for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { size_t p = (size_t)y * W + x; A &a = r[lab[p]]; const f32 *I = &rgb[p * 3];
  EACH if (!ok[p]) continue; a.n++; a.x += x + .5; a.y += y + .5; for (int c = 0; c < 3; c++) a.c[c] += I[c]; }
  for (A &a : r) { f64 n = max(a.n, 1.); a.x /= n; a.y /= n; for (f64 &c : a.c) c /= n; }
  EACH if (!ok[p]) continue; f64 u = x + .5 - a.x, v = y + .5 - a.y; a.xx += u * u; a.xy += u * v; a.yy += v * v; for (int c = 0; c < 3; c++) { f64 d = I[c] - a.c[c]; a.bx[c] += u * d; a.by[c] += v * d; } }
  for (A &a : r) { if (a.n < 16) continue;         // root = M^(1/2); top singular direction of root^-1 B
    f64 det = a.xx * a.yy - a.xy * a.xy, sd = sqrt(det), t = sqrt(a.xx + a.yy + 2 * sd), p = (a.xx + sd) / t, q = a.xy / t, s = (a.yy + sd) / t, id = 1 / (p * s - q * q), X[3], Y[3], g11 = 0, g12 = 0, g22 = 0;
    for (int c = 0; c < 3; c++) { X[c] = (s * a.bx[c] - q * a.by[c]) * id; Y[c] = (p * a.by[c] - q * a.bx[c]) * id; g11 += X[c] * X[c]; g12 += X[c] * Y[c]; g22 += Y[c] * Y[c]; }
    f64 th = 0.5 * atan2(2 * g12, g11 - g22), ux = cos(th), uy = sin(th), gain = 0; for (int c = 0; c < 3; c++) { a.s[c] = ux * X[c] + uy * Y[c]; gain += a.s[c] * a.s[c]; }
    a.ax = (s * ux - q * uy) * id; a.ay = (p * uy - q * ux) * id; a.keep = gain > log(a.n) * SIGMA * SIGMA; }
  EACH if (!ok[p] || !a.keep) continue; f64 t = (x + .5 - a.x) * a.ax + (y + .5 - a.y) * a.ay; a.lo = min(a.lo, t); a.hi = max(a.hi, t); }
  EACH if (!a.keep) continue; f64 t = min(max((x + .5 - a.x) * a.ax + (y + .5 - a.y) * a.ay, a.lo), a.hi); for (int c = 0; c < 3; c++) { f64 d = a.c[c] + t * a.s[c] - I[c], e = C[(size_t)lab[p] * 3 + c] - I[c]; a.el += d * d; a.ef += e * e; } }
#undef EACH
  vector<Shade> o(K); for (i32 i = 0; i < K; i++) { A &a = r[i]; f64 q = a.ax * a.ax + a.ay * a.ay; if (!a.keep || a.el >= a.ef || a.hi <= a.lo || q <= 0) continue; Shade &s = o[i]; int m = 0; s.x0 = a.x + a.ax / q * a.lo; s.y0 = a.y + a.ay / q * a.lo; s.x1 = a.x + a.ax / q * a.hi; s.y1 = a.y + a.ay / q * a.hi;
    for (int c = 0; c < 3; c++) { s.a[c] = min(max((int)lround(a.c[c] + a.lo * a.s[c]), 0), 255); s.b[c] = min(max((int)lround(a.c[c] + a.hi * a.s[c]), 0), 255); m = max(m, abs(s.a[c] - s.b[c])); } s.on = m >= 3; }
  return o;
}
struct Q2 { i32 x, y; };                            // tenths of a working pixel
static void num(std::string &o, i32 v, bool first) { if (v < 0) { o += '-'; v = -v; } else if (!first) o += ' '; if (v >= 10 || v == 0) o += std::to_string(v / 10); if (v % 10) { o += '.'; o += char('0' + v % 10); } }
static void hex(std::string &o, const int *c) { char b[8]; snprintf(b, 8, "#%02x%02x%02x", c[0], c[1], c[2]); if (b[1] == b[2] && b[3] == b[4] && b[5] == b[6]) { b[2] = b[3]; b[3] = b[5]; b[4] = 0; } o += b; }
static void put_seg(std::string &o, Q2 a, Q2 b, Q2 c, Q2 e) { f64 dx = e.x - a.x, dy = e.y - a.y, n = hypot(dx, dy); f64 dev = n == 0 ? 0 : max(fabs(dx * (b.y - a.y) - dy * (b.x - a.x)), fabs(dx * (c.y - a.y) - dy * (c.x - a.x))) / n;
  if (n > 0 && dev < 1) { o += 'l'; num(o, e.x - a.x, true); num(o, e.y - a.y, false); } else if (n > 0 || b.x != a.x || b.y != a.y) { o += 'c'; num(o, b.x - a.x, true); num(o, b.y - a.y, false); num(o, c.x - a.x, false); num(o, c.y - a.y, false); num(o, e.x - a.x, false); num(o, e.y - a.y, false); } }
// With a palette, shapes are written colour by colour, each colour in a group of its own.
static void write_svg(const vector<Shade> &sh, int w0, int h0, const vector<uint8_t> &hidden) {
  size_t A = arcs.size(); vector<vector<Q2>> Q(A); vector<std::string> fwd(A); vector<vector<std::pair<i32, bool>>> inc(K);
  for (size_t i = 0; i < A; i++) { for (Bez &b : curves[i]) { for (P2 p : b.p) Q[i].push_back({(i32)lround(p.x * 10), (i32)lround(p.y * 10)}); size_t n = Q[i].size(); put_seg(fwd[i], Q[i][n - 4], Q[i][n - 3], Q[i][n - 2], Q[i][n - 1]); } if (arcs[i].r >= 0) inc[arcs[i].r].push_back({(i32)i, false}); if (arcs[i].l >= 0) inc[arcs[i].l].push_back({(i32)i, true}); }
  vector<i32> ord(K), rank(K); for (i32 i = 0; i < K; i++) ord[i] = i; vector<f64> total(inks.size() + 1); if (inks.size()) for (i32 i = 0; i < K; i++) total[own[i]] += areas[i];
  std::stable_sort(ord.begin(), ord.end(), [&](i32 a, i32 b) { if (inks.size() && own[a] != own[b]) return total[own[a]] != total[own[b]] ? total[own[a]] > total[own[b]] : own[a] < own[b]; return areas[a] > areas[b]; }); for (i32 i = 0; i < K; i++) rank[ord[i]] = i;
  std::string defs, under, body, d, col; auto key = [](Q2 q) { return (int64_t)q.x << 32 | (uint32_t)q.y; }; char buf[400]; int group = -1;
  auto solid = [&](i32 r) { return inks.empty() || (own[r] < inks.size() && inks[own[r]].alpha == 255); };
  for (i32 r : ord) { if (hidden.size() && hidden[r]) continue; if (inks.size() && own[r] != group) { body += group < 0 ? "<g>\n" : "</g>\n<g>\n"; group = own[r]; } auto &I = inc[r]; std::unordered_map<int64_t, vector<int>> at; for (int i = 0; i < (int)I.size(); i++) at[key(I[i].second ? Q[I[i].first].back() : Q[I[i].first][0])].push_back(i);
    d.clear(); vector<uint8_t> used(I.size());
    for (size_t s = 0; s < I.size(); s++) { if (used[s]) continue; Q2 st = I[s].second ? Q[I[s].first].back() : Q[I[s].first][0], cur = st; int nx = s; d += 'M'; num(d, st.x, true); num(d, st.y, false);
      while (nx >= 0) { used[nx] = 1; auto &q = Q[I[nx].first]; if (I[nx].second) { for (int j = (int)q.size() - 4; j >= 0; j -= 4) put_seg(d, q[j + 3], q[j + 2], q[j + 1], q[j]); cur = q[0]; } else { d += fwd[I[nx].first]; cur = q.back(); }
        if (cur.x == st.x && cur.y == st.y) break; nx = -1; auto f = at.find(key(cur)); if (f != at.end()) { auto &v = f->second; while (v.size() && used[v.back()]) v.pop_back(); if (v.size()) nx = v.back(); } }
      d += 'z'; }
    col.clear(); if (sh[r].on) { const Shade &s = sh[r]; std::string a, b; hex(a, s.a); hex(b, s.b); snprintf(buf, 400, "<linearGradient id=\"g%d\" x1=\"%.1f\" y1=\"%.1f\" x2=\"%.1f\" y2=\"%.1f\" gradientUnits=\"userSpaceOnUse\"><stop stop-color=\"%s\"/><stop offset=\"1\" stop-color=\"%s\"/></linearGradient>\n", r, s.x0, s.y0, s.x1, s.y1, a.c_str(), b.c_str()); defs += buf; col = "url(#g" + std::to_string(r) + ")"; }
    else { int c[3]; for (int i = 0; i < 3; i++) c[i] = lround(C[(size_t)r * 3 + i]); hex(col, c); }
    body += "<path fill=\"" + col + "\" d=\"" + d + "\""; if (!solid(r)) { snprintf(buf, 400, " fill-opacity=\"%.3g\"", inks[own[r]].alpha / 255.); body += buf; } body += "/>\n"; d.clear();
    for (auto &p : I) { Arc &a = arcs[p.first]; if (a.l < 0 || a.r < 0) continue; i32 o = p.second ? a.r : a.l; if (rank[o] <= rank[r] || (hidden.size() && hidden[o]) || !solid(r) || !solid(o)) continue; d += 'M'; num(d, Q[p.first][0].x, true); num(d, Q[p.first][0].y, false); d += fwd[p.first]; }
    if (d.size()) under += "<path stroke=\"" + col + "\" d=\"" + d + "\"/>\n"; }
  snprintf(buf, 400, "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 %d %d\" width=\"%d\" height=\"%d\" preserveAspectRatio=\"none\">\n<defs>\n", W, H, w0, h0); svg = buf; svg.reserve(svg.size() + defs.size() + under.size() + body.size() + 200); svg += defs; snprintf(buf, 400, "</defs>\n<g fill=\"none\" stroke-width=\"%.3g\">\n", 1.5 * max(1., (f64)W / w0)); svg += buf; svg += under; svg += "</g>\n"; svg += body; if (group >= 0) svg += "</g>\n"; svg += "</svg>\n";
}

// ------------------------------------------------------------------- driver
static vector<uint8_t> input, palette; static vector<i32> base;   // base: labels of the unlimited segmentation
EXPORT("input_ptr") uint8_t *input_ptr(int bytes) { input.assign(bytes, 0); return input.data(); }
// Optional inputs, set before run(): RGBA palette entries, and labels saved from an
// earlier run on the same picture and settings, which skip the search for shapes.
EXPORT("palette_ptr") uint8_t *palette_ptr(int colors) { palette.assign((size_t)min(max(colors, 0), 64) * 4, 0); return palette.data(); }
EXPORT("labels_ptr") i32 *labels_ptr(int count) { base.assign(count, 0); return base.data(); }
EXPORT("labels") i32 *labels() { return base.data(); }
EXPORT("labels_len") int labels_len() { return base.size(); }
EXPORT("svg_ptr") const char *svg_ptr() { return svg.data(); }
EXPORT("svg_len") int svg_len() { return svg.size(); }
EXPORT("run") int run(int w, int h, f64 detail, f64 max_pixels) {
  init_tables(); progress(0, 0); size_t N = (size_t)w * h; f64 z = min(2., sqrt(max_pixels / N)); W = max(1, (int)lround(w * z)); H = max(1, (int)lround(h * z));
  vector<f32> px(N * 3), al; bool clear = false; for (size_t i = 0; i < N; i++) { for (int c = 0; c < 3; c++) px[i * 3 + c] = input[i * 4 + c]; clear |= input[i * 4 + 3] < 255; }
  if (clear) { al.resize(N); size_t solid = 0; for (size_t i = 0; i < N; i++) { al[i] = input[i * 4 + 3] / 255.f; solid += al[i] > .5; }    // see-through areas get the primary colour least like the picture
    f64 far[8]; std::fill(far, far + 8, 1e300); size_t st = max<size_t>(1, solid / 5000), q = 0; for (size_t i = 0; i < N; i++) if (al[i] > .5 && q++ % st == 0) for (int k = 0; k < 8; k++) { f64 d = 0; for (int c = 0; c < 3; c++) { f64 t = px[i * 3 + c] - (k >> (2 - c) & 1) * 255.; d += t * t; } far[k] = min(far[k], d); }
    int k = solid ? std::max_element(far, far + 8) - far : 0; for (size_t i = 0; i < N; i++) for (int c = 0; c < 3; c++) px[i * 3 + c] = px[i * 3 + c] * al[i] + (k >> (2 - c) & 1) * 255.f * (1 - al[i]); al = resize(al, w, h, 1, W, H); }
  vector<uint8_t>().swap(input); rgb = resize(px, w, h, 3, W, H); vector<f32>().swap(px); for (f32 &v : rgb) v = min(max(v, 0.f), 255.f);
  size_t M = (size_t)W * H; img.resize(M * 3); for (size_t i = 0; i < M; i++) to_lab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], &img[i * 3]);
  f64 lam = PRICE * z / (detail * detail);
  if (base.size() == M) { lab = base; K = 1 + *std::max_element(lab.begin(), lab.end()); } else { segment(lam); base = lab; }
  vector<uint8_t> hidden; if (clear) { vector<f64> a(K), c(K); for (size_t i = 0; i < M; i++) { a[lab[i]] += al[i]; c[lab[i]]++; } hidden.resize(K); for (i32 i = 0; i < K; i++) hidden[i] = a[i] / max(c[i], 1.) < .5; }
  inks.clear(); for (size_t i = 0; i < palette.size(); i += 4) { Ink k; for (int c = 0; c < 3; c++) k.rgb[c] = palette[i + c]; to_lab(k.rgb[0], k.rgb[1], k.rgb[2], k.lab); k.alpha = palette[i + 3]; inks.push_back(k); }
  if (inks.size()) { progress(4, 0); limit_colors(lam, hidden); hidden.assign(K, 0); for (i32 i = 0; i < K; i++) hidden[i] = own[i] == inks.size() || !inks[own[i]].alpha; }
  vector<f32>().swap(img); progress(2, 0);
  planar_map(); Stat s = stats(rgb); C.assign(s.m.begin(), s.m.end());
  R.resize(M * 3); res.resize(M * 3); psf = 0; optimize(ITERS); progress(3, 0);
  fit_curves(TOL * z); vector<P2> fV; vector<Edge> fE; flatten(fV, fE); progress(3, .3); for (int i = 0; i < 8; i++) { rasterize(fV, fE); residual(); update_colors(fV, fE); }
  for (auto *v : {&R, &res}) vector<f32>().swap(*v); progress(3, .7);
  // Outlines were fitted with the picture's own colours, which keeps edges true; now paint with the palette's.
  if (inks.size()) for (i32 i = 0; i < K; i++) if (own[i] < inks.size()) for (int c = 0; c < 3; c++) C[(size_t)i * 3 + c] = inks[own[i]].rgb[c];
  write_svg(inks.size() ? vector<Shade>(K) : fit_shading(), w, h, hidden);
  vector<f32>().swap(rgb); vector<i32>().swap(lab); int k = 0; for (i32 i = 0; i < K; i++) k += !(hidden.size() && hidden[i]); progress(3, 1); return k;
}
