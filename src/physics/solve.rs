//! 柔体の小刻みの解。src/physics/world.ts の substep と同じ式を、同じ順番で計算する。
//! 足す順と掛ける順を変えると、結果が末尾の桁で変わる。両方を同時に直し、tests/solve.test.ts で一致を確かめる。
//! 辺と小立方体は、粒子を共有しない2つを組にして並べて解く。並べ方(solve.ts の pairs)は、
//! 粒子を共有するものどうしの順番を変えないので、一つずつ順に解いたのと同じ結果になる。
//! 作り直しは npm run wasm
#![no_std]
#![no_main]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { unreachable() }

/// 1つの塊。番地はどれも、このモジュールのメモリの中のもの。inv は粒子の番号×3で引く
#[repr(C)]
struct Body {
    n: u32, awake: u32,
    x: *mut f64, prev: *mut f64, v: *mut f64, acc: *const f64, inv: *const f64,
    edges: u32, edge: *const Edges,
    hexes: u32, hex: *const Hexes, tet: *const i32,
}
/// 辺を2つ。a と c は粒子の番号×3、残りは長さ、分母の逆数、両端の質量の逆数
#[repr(C)]
struct Edges { a: [u32; 2], c: [u32; 2], len: [f64; 2], den: [f64; 2], wa: [f64; 2], wc: [f64; 2] }
/// 小立方体を2つ。8頂点の番号×3、向き、もとの番号。相手がいなければ、同じものが2つ並ぶ
#[repr(C)]
struct Hexes { i: [[u32; 2]; 8], s: [f64; 2], k: [u32; 2] }
/// 接触1点。b が負なら相手は面で、far は向かいの壁までの距離
#[repr(C)]
struct Contact {
    a: i32, b: i32, first: i32, _pad: i32,
    ia: [u32; 8], ib: [u32; 8], wa: [f64; 8], wb: [f64; 8],
    n: [f64; 3], far: f64, push: f64,
    /// 起きている側の質量の逆数を、重みの2乗で足したもの。刻みの間は変わらないので、solve の初めに一度だけ求める
    m: f64,
}
#[repr(C)]
struct Way { h: f64, g: f64, alpha_v: f64, rest: f64, alpha_c: f64, friction: f64, steps: u32 }

#[inline(always)] unsafe fn xy(p: *const f64, i: u32) -> v128 { v128_load(p.add(i as usize) as *const v128) }
#[inline(always)] unsafe fn z(p: *const f64, i: u32) -> f64 { *p.add(i as usize + 2) }
#[inline(always)] unsafe fn put(p: *mut f64, i: u32, a: v128, c: f64) { v128_store(p.add(i as usize) as *mut v128, a); *p.add(i as usize + 2) = c }
#[inline(always)] fn sum(a: v128) -> f64 { f64x2_extract_lane::<0>(a) + f64x2_extract_lane::<1>(a) }

/// 三つ組。(x, y) と z に分けて持つ
#[derive(Clone, Copy)]
struct V { p: v128, z: f64 }
#[inline(always)] unsafe fn at(x: *const f64, i: u32) -> V { V { p: xy(x, i), z: z(x, i) } }
impl V {
    #[inline(always)] fn sub(self, o: V) -> V { V { p: f64x2_sub(self.p, o.p), z: self.z - o.z } }
    #[inline(always)] fn add(self, o: V) -> V { V { p: f64x2_add(self.p, o.p), z: self.z + o.z } }
    #[inline(always)] fn neg(self) -> V { V { p: f64x2_neg(self.p), z: -self.z } }
    #[inline(always)] fn dot(self, o: V) -> f64 { sum(f64x2_mul(self.p, o.p)) + self.z * o.z }
    /// (y, z) と (z, x)
    #[inline(always)] fn turn(self) -> T {
        let zz = f64x2_splat(self.z);
        T { yz: i64x2_shuffle::<1, 2>(self.p, zz), zx: i64x2_shuffle::<0, 2>(zz, self.p), xy: self.p }
    }
}
#[derive(Clone, Copy)]
struct T { yz: v128, zx: v128, xy: v128 }
impl T {
    #[inline(always)] fn cross(self, o: T) -> V {
        let m = f64x2_mul(self.xy, i64x2_shuffle::<1, 0>(o.xy, o.xy));
        V { p: f64x2_sub(f64x2_mul(self.yz, o.zx), f64x2_mul(self.zx, o.yz)), z: f64x2_extract_lane::<0>(m) - f64x2_extract_lane::<1>(m) }
    }
}

/// 2つ分の三つ組。成分ごとに並べて持つ
#[derive(Clone, Copy)]
struct P { x: v128, y: v128, z: v128 }
#[inline(always)] fn add(a: v128, b: v128) -> v128 { f64x2_add(a, b) }
#[inline(always)] fn sub(a: v128, b: v128) -> v128 { f64x2_sub(a, b) }
#[inline(always)] fn mul(a: v128, b: v128) -> v128 { f64x2_mul(a, b) }
#[inline(always)] fn div(a: v128, b: v128) -> v128 { f64x2_div(a, b) }
#[inline(always)] unsafe fn two(p: &[f64; 2]) -> v128 { v128_load(p.as_ptr() as *const v128) }
#[inline(always)]
unsafe fn load(x: *const f64, i: &[u32; 2]) -> P {
    let (a, b) = (xy(x, i[0]), xy(x, i[1]));
    let z = v128_load64_lane::<1>(v128_load64_zero(x.add(i[0] as usize + 2) as *const u64), x.add(i[1] as usize + 2) as *const u64);
    P { x: i64x2_shuffle::<0, 2>(a, b), y: i64x2_shuffle::<1, 3>(a, b), z }
}
#[inline(always)]
unsafe fn store(x: *mut f64, i: &[u32; 2], p: P) {
    let (a, b) = (x.add(i[0] as usize), x.add(i[1] as usize));
    v128_store(a as *mut v128, i64x2_shuffle::<0, 2>(p.x, p.y)); v128_store64_lane::<0>(p.z, a.add(2) as *mut u64);
    v128_store(b as *mut v128, i64x2_shuffle::<1, 3>(p.x, p.y)); v128_store64_lane::<1>(p.z, b.add(2) as *mut u64);
}
impl P {
    #[inline(always)] fn sub(self, o: P) -> P { P { x: sub(self.x, o.x), y: sub(self.y, o.y), z: sub(self.z, o.z) } }
    #[inline(always)] fn add(self, o: P) -> P { P { x: add(self.x, o.x), y: add(self.y, o.y), z: add(self.z, o.z) } }
    #[inline(always)] fn neg(self) -> P { P { x: f64x2_neg(self.x), y: f64x2_neg(self.y), z: f64x2_neg(self.z) } }
    #[inline(always)] fn times(self, k: v128) -> P { P { x: mul(self.x, k), y: mul(self.y, k), z: mul(self.z, k) } }
    #[inline(always)] fn dot(self, o: P) -> v128 { add(add(mul(self.x, o.x), mul(self.y, o.y)), mul(self.z, o.z)) }
    #[inline(always)] fn cross(self, o: P) -> P {
        P { x: sub(mul(self.y, o.z), mul(self.z, o.y)), y: sub(mul(self.z, o.x), mul(self.x, o.z)), z: sub(mul(self.x, o.y), mul(self.y, o.x)) }
    }
}

#[inline(never)]
unsafe fn edges(b: &Body, g: f64) {
    let (x, prev, g, tiny) = (b.x, b.prev, f64x2_splat(g), f64x2_splat(1e-12));
    for i in 0..b.edges as usize {
        let e = &*b.edge.add(i);
        let (pa, pc) = (load(x, &e.a), load(x, &e.c));
        let d = pa.sub(pc);
        let l = add(f64x2_sqrt(d.dot(d)), tiny);
        // 辺方向の変化速度に比例する粘性を同じ式に含める
        let dc = div(d.dot(d.sub(load(prev, &e.a)).add(load(prev, &e.c))), l);
        let lam = div(mul(f64x2_neg(add(sub(l, two(&e.len)), mul(g, dc))), two(&e.den)), l);
        store(x, &e.a, pa.add(d.times(mul(lam, two(&e.wa)))));
        store(x, &e.c, pc.sub(d.times(mul(lam, two(&e.wc)))));
    }
}

#[inline(never)]
unsafe fn volumes(b: &Body, w: &Way) {
    let (x, inv, lim) = (b.x, b.inv, w.rest * 0.18);
    let (rest, alpha, six, low, low2) = (f64x2_splat(w.rest), f64x2_splat(w.alpha_v), f64x2_splat(6.0), f64x2_splat(lim), f64x2_splat(lim * 2.0));
    for k in 0..b.hexes as usize {
        let h = &*b.hex.add(k);
        let (s, i) = (two(&h.s), &h.i);
        // 頂点7を原点にとる
        let q = [load(x, &i[0]), load(x, &i[1]), load(x, &i[2]), load(x, &i[3]), load(x, &i[4]), load(x, &i[5]), load(x, &i[6]), load(x, &i[7])];
        let o = q[7];
        let (p, a, bb, d, c, e, f) = (q[0].sub(o), q[1].sub(o), q[2].sub(o), q[3].sub(o), q[4].sub(o), q[5].sub(o), q[6].sub(o));
        let (ab, bc, ca) = (a.cross(bb), bb.cross(c), c.cross(a));
        let n = ab.add(bc).add(ca);
        let vm = a.dot(bc);
        let (v3, v6, v5) = (d.dot(ab), f.dot(bc), e.dot(ca));
        let v0 = sub(p.dot(n), vm);
        let vol = mul(s, sub(sub(sub(add(vm, v0), v3), v5), v6));
        let (gd, gf, ge) = (ab.neg(), bc.neg(), ca.neg());
        let ga = bb.cross(p).add(p.cross(c)).sub(bb.cross(d)).sub(e.cross(c));
        let gb = c.cross(p).add(p.cross(a)).sub(c.cross(f)).sub(d.cross(a));
        let gc = a.cross(p).add(p.cross(bb)).sub(a.cross(e)).sub(f.cross(bb));
        let gh = n.add(gd).add(ge).add(gf).add(ga).add(gb).add(gc).neg();
        let u = |j: usize| v128_load64_lane::<1>(v128_load64_zero(inv.add(i[j][0] as usize) as *const u64), inv.add(i[j][1] as usize) as *const u64);
        let (w0, w1, w2, w3, w4, w5, w6, w7) = (u(0), u(1), u(2), u(3), u(4), u(5), u(6), u(7));
        let mut m = mul(w0, n.dot(n));
        for (w, g) in [(w3, gd), (w5, ge), (w6, gf), (w1, ga), (w2, gb), (w4, gc), (w7, gh)] { m = add(m, mul(w, g.dot(g))) }
        let lam = div(div(mul(s, f64x2_neg(sub(div(vol, six), rest))), add(div(m, f64x2_splat(36.0)), alpha)), six);
        for (j, w, g) in [(0, w0, n), (1, w1, ga), (2, w2, gb), (3, w3, gd), (4, w4, gc), (5, w5, ge), (6, w6, gf), (7, w7, gh)] { store(x, &i[j], q[j].add(g.times(mul(lam, w)))) }
        let bad = v128_or(v128_or(v128_or(f64x2_lt(mul(s, vm), low2), f64x2_lt(mul(s, v0), low)), v128_or(f64x2_lt(mul(s, f64x2_neg(v3)), low), f64x2_lt(mul(s, f64x2_neg(v5)), low))), f64x2_lt(mul(s, f64x2_neg(v6)), low));
        if v128_any_true(bad) {
            let mask = i64x2_bitmask(bad);
            for r in 0..2 {
                if mask >> r & 1 == 0 || r == 1 && h.k[0] == h.k[1] { continue }
                for t in 0..5 { guard(b, (h.k[r] as usize * 5 + t) * 4, if t == 0 { lim * 2.0 } else { lim }) }
            }
        }
    }
}

/// 裏返りかけた四面体を押し戻す
#[inline(never)]
unsafe fn guard(b: &Body, q: usize, min6: f64) {
    let id = |k: usize| *b.tet.add(q + k) as u32;
    let x = b.x;
    let o = at(x, id(0) * 3);
    let (a, c, d) = (at(x, id(1) * 3).sub(o), at(x, id(2) * 3).sub(o), at(x, id(3) * 3).sub(o));
    let (ta, tc, td) = (a.turn(), c.turn(), d.turn());
    let (g1, g2, g3) = (tc.cross(td), td.cross(ta), ta.cross(tc));
    let v = a.dot(g1);
    if v >= min6 { return }
    let g = [g1.add(g2).add(g3).neg(), g1, g2, g3];
    let mut w = 1e-9;
    for k in 0..4 { w += *b.inv.add(id(k) as usize * 3) * g[k].dot(g[k]) }
    let t = (min6 - v) / w;
    let lam = if t > 0.01 { 0.01 } else { t } * 0.6;
    for k in 0..4 {
        let (i, m) = (id(k) * 3, lam * *b.inv.add(id(k) as usize * 3));
        let t = at(x, i);
        put(x, i, f64x2_add(t.p, f64x2_mul(f64x2_splat(m), g[k].p)), t.z + m * g[k].z);
    }
}

#[inline(always)]
unsafe fn contacts(bodies: *const Body, list: *mut Contact, n: u32, s: u32, w: &Way) {
    for q in 0..n {
        let c = &mut *list.add((if s & 1 == 1 { n - 1 - q } else { q }) as usize);
        let a = &*bodies.add(c.a as usize);
        let nor = V { p: v128_load(c.n.as_ptr() as *const v128), z: c.n[2] };
        let sum = |y: *const f64, i: &[u32; 8], w: &[f64; 8]| -> [V; 8] {
            core::array::from_fn(|e| V { p: f64x2_mul(f64x2_splat(w[e]), xy(y, i[e])), z: w[e] * z(y, i[e]) })
        };
        /// a の点から b の点を引いた差。足す順は world.ts と同じ
        macro_rules! apart { ($f:ident) => {{
            let zero = V { p: f64x2_splat(0.0), z: 0.0 };
            let mut p = sum(a.$f, &c.ia, &c.wa).into_iter().fold(zero, |p, v| p.add(v));
            if c.b >= 0 { let b = &*bodies.add(c.b as usize); p = sum(b.$f, &c.ib, &c.wb).into_iter().fold(p, |p, v| p.sub(v)); }
            p
        }} }
        let (p, m) = (apart!(x), c.m);
        let gap = if c.b >= 0 { nor.dot(p) } else { nor.dot(p) + c.far };
        if gap >= 0.0 { continue }
        let lam = -gap / (m + w.alpha_c);
        if c.first < 0 { c.first = s as i32 }
        c.push += lam;
        // 接線方向の滑りを、押す強さに比例する範囲で止める
        let mut t = p.sub(apart!(prev));
        let tn = t.dot(nor);
        t = V { p: f64x2_sub(t.p, f64x2_mul(f64x2_splat(tn), nor.p)), z: t.z - tn * nor.z };
        let tl = f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(t.dot(t))));
        let f = if tl > 1e-9 { let r = (w.friction * lam * m) / tl; (if r > 1.0 { 1.0 } else { r }) / m } else { 0.0 };
        let i = V { p: f64x2_sub(f64x2_mul(nor.p, f64x2_splat(lam)), f64x2_mul(t.p, f64x2_splat(f))), z: nor.z * lam - t.z * f };
        if a.awake == 1 {
            for e in 0..8 {
                let j = c.ia[e];
                let u = c.wa[e] * *a.inv.add(j as usize);
                let y = at(a.x, j);
                put(a.x, j, f64x2_add(y.p, f64x2_mul(f64x2_splat(u), i.p)), y.z + u * i.z);
            }
        }
        if c.b >= 0 {
            let b = &*bodies.add(c.b as usize);
            if b.awake == 1 {
                for e in 0..8 {
                    let j = c.ib[e];
                    let u = c.wb[e] * *b.inv.add(j as usize);
                    let y = at(b.x, j);
                    put(b.x, j, f64x2_sub(y.p, f64x2_mul(f64x2_splat(u), i.p)), y.z - u * i.z);
                }
            }
        }
    }
}

/// 起きている塊をすべて、steps 回の小刻みぶん進める。眠っている塊は、支えとして読むだけ
#[no_mangle]
unsafe extern "C" fn solve(bodies: *const Body, count: u32, list: *mut Contact, n: u32, w: &Way) {
    let h = f64x2_splat(w.h);
    let ih = 1.0 / w.h;
    for k in 0..n as usize {
        let c = &mut *list.add(k);
        let a = &*bodies.add(c.a as usize);
        c.m = 0.0;
        let mut add = |b: &Body, i: &[u32; 8], w: &[f64; 8]| {
            let on = if b.awake == 1 { 1.0 } else { 0.0 };
            for e in 0..8 { c.m += w[e] * w[e] * *b.inv.add(i[e] as usize) * on }
        };
        add(a, &c.ia, &c.wa);
        if c.b >= 0 { add(&*bodies.add(c.b as usize), &c.ib, &c.wb) }
    }
    for s in 0..w.steps {
        for k in 0..count as usize {
            let b = &*bodies.add(k);
            if b.awake != 1 { continue }
            let len = b.n as usize * 3;
            let mut i = 0;
            while i + 1 < len {
                let x = v128_load(b.x.add(i) as *const v128);
                v128_store(b.prev.add(i) as *mut v128, x);
                let u = f64x2_add(v128_load(b.v.add(i) as *const v128), f64x2_mul(v128_load(b.acc.add(i) as *const v128), h));
                v128_store(b.x.add(i) as *mut v128, f64x2_add(x, f64x2_mul(u, h)));
                i += 2;
            }
            if i < len { let x = *b.x.add(i); *b.prev.add(i) = x; *b.x.add(i) = x + (*b.v.add(i) + *b.acc.add(i) * w.h) * w.h }
            edges(b, w.g);
            volumes(b, w);
        }
        contacts(bodies, list, n, s, w);
        for k in 0..count as usize {
            let b = &*bodies.add(k);
            if b.awake != 1 { continue }
            let len = b.n as usize * 3;
            for i in 0..len { *b.v.add(i) = (*b.x.add(i) - *b.prev.add(i)) * ih }
        }
    }
}
