"""Regenerates reference-exact.json: reference values computed in high-precision decimal
arithmetic from defining series and closed forms, independent of any floating-point
library. Run with:  python3 -I reference_exact.py > reference-exact.json
It takes about two minutes, most of it on the series for parameters of 1e8 and more.
Nothing here is needed to run the tests; it documents where the numbers come from."""

import json
from decimal import Decimal, getcontext
from fractions import Fraction

getcontext().prec = 90


def D(x):
    """Exact decimal value of a float (or int)."""
    return Decimal(x)


def bernoulli(n_max):
    b = [Fraction(0)] * (n_max + 1)
    b[0] = Fraction(1)
    for m in range(1, n_max + 1):
        acc = Fraction(0)
        binom = 1
        for k in range(m):
            acc += binom * b[k]
            binom = binom * (m + 1 - k) // (k + 1)
        b[m] = -acc / (m + 1)
    return b


BERNOULLI = bernoulli(60)
_PI = {}


def pi():
    """pi to the current precision, by the series in the decimal module's documentation."""
    prec = getcontext().prec
    if prec not in _PI:
        getcontext().prec = prec + 5
        lasts, t, total, n, na, d, da = 0, Decimal(3), 3, 1, 0, 0, 24
        while total != lasts:
            lasts = total
            n, na = n + na, na + 8
            d, da = d + da, da + 32
            t = (t * n) / d
            total += t
        getcontext().prec = prec
        _PI[prec] = +total
    return _PI[prec]


def ln_sqrt_2pi():
    return (2 * pi()).ln() / 2


def lgamma(x):
    """ln Gamma(x) for a positive Decimal x: recurrence up to x + 100, then Stirling."""
    shift = 0 if x >= 100 else 100
    log_product = Decimal(0)
    for i in range(shift):
        log_product += (x + i).ln()
    z = x + shift
    total = (z - Decimal("0.5")) * z.ln() - z + ln_sqrt_2pi()
    for k in range(1, 30):
        b = BERNOULLI[2 * k]
        total += Decimal(b.numerator) / Decimal(b.denominator) / (2 * k * (2 * k - 1)) / z ** (2 * k - 1)
    return total - log_product


def gamma_p(a, x):
    """Regularized lower incomplete gamma by its (all-positive) power series."""
    term = Decimal(1)
    total = Decimal(1)
    n = 0
    while True:
        n += 1
        term *= x / (a + n)
        total += term
        if term < total * Decimal(10) ** (5 - getcontext().prec) and x < a + n:
            break
    return (a * x.ln() - x - lgamma(a + 1)).exp() * total


def gamma_tails(a, x):
    """(P, Q) of the incomplete gamma function. Q is what is left of 1 after subtracting the
    series for P, so an upper tail too small for the usual precision is recomputed with more."""
    old = getcontext().prec
    try:
        p = gamma_p(D(a), D(x))
        if 1 - p < Decimal("1e-60"):
            getcontext().prec = 460
            p = gamma_p(D(a), D(x))
        return p, 1 - p
    finally:
        getcontext().prec = old


def beta_series(a, b, x):
    """I_x(a, b) by the hypergeometric series: all terms positive, quick for x <= 1/2 and
    convergent for every x < 1."""
    term = Decimal(1)
    total = Decimal(1)
    n = 0
    while True:
        term *= x * (a + b + n) / (a + 1 + n)
        total += term
        n += 1
        if term < total * Decimal(10) ** (5 - getcontext().prec) and x * (a + b + n) < (a + 1 + n):
            break
    log_pre = a * x.ln() + b * (1 - x).ln() - a.ln() - (lgamma(a) + lgamma(b) - lgamma(a + b))
    return log_pre.exp() * total


def beta_inc(a, b, x):
    half = Decimal("0.5")
    if x <= half:
        lower = beta_series(a, b, x)
        return lower, 1 - lower
    upper = beta_series(b, a, 1 - x)
    return 1 - upper, upper


def beta_tails(a, b, x):
    """(I_x(a, b), 1 - I_x(a, b)) with each tail from its own series, so that neither is a
    difference; that the two add up to 1 checks the pair."""
    lower = beta_series(D(a), D(b), D(x))
    upper = beta_series(D(b), D(a), 1 - D(x))
    assert abs(lower + upper - 1) < Decimal(10) ** (12 - getcontext().prec), (a, b, x)
    return lower, upper


def t_tails(df, t, prec):
    """(cdf, sf) of Student's t with even df, from Abramowitz & Stegun 26.7.4."""
    old = getcontext().prec
    getcontext().prec = prec
    try:
        nu = Decimal(df)
        tt = D(abs(t))
        sin_theta = tt / (nu + tt * tt).sqrt()
        cos2 = nu / (nu + tt * tt)
        term = Decimal(1)
        total = Decimal(1)
        for j in range(1, df // 2):
            term *= cos2 * (2 * j - 1) / (2 * j)
            total += term
        a = sin_theta * total
        big, small = (1 + a) / 2, (1 - a) / 2
        if small < Decimal(10) ** (40 - prec):
            return None  # the small tail was lost to cancellation at this precision
        return (big, small) if t >= 0 else (small, big)
    finally:
        getcontext().prec = old


def normal_tail_and_density(z, prec=1000):
    """(P(Z > z), density at z) of the standard normal for z > 0, from
    Phi(z) - 1/2 = phi(z) * sum_k z^(2k+1) / (1 * 3 * ... * (2k+1)).
    The terms grow as large as exp(z^2 / 2) before they shrink, and the tail is what is left
    of 1/2 after subtracting their sum, hence the very high working precision."""
    old = getcontext().prec
    getcontext().prec = prec
    try:
        zz = D(z)
        density = (-(zz * zz) / 2).exp() / (2 * pi()).sqrt()
        term = zz
        total = zz
        k = 0
        while term > total * Decimal(10) ** (20 - prec):
            k += 1
            term = term * zz * zz / (2 * k + 1)
            total += term
        return Decimal("0.5") - density * total, density
    finally:
        getcontext().prec = old


def f(d):
    return float(d)


out = {"generator": "python decimal, 90 digits (more where a result is a small difference of large terms)"}

xs = [1e-10, 0.001, 0.1, 0.3, 0.5, 0.75, 0.999, 1.0001, 1.3, 1.5, 1.9, 2.0000001, 2.4, 2.6, 3.7, 7.5, 11.99, 12.0, 15.5, 100.0, 1000.5, 1e6, 1e15]
out["logGamma"] = {"x": xs, "value": [f(lgamma(D(x))) for x in xs]}

zs = [0.3, 0.7, 1.0, 1.96, 2.5, 4.1, 6.0, 8.0, 12.3, 20.7, 30.1, 37.0]
normal_values = [normal_tail_and_density(z) for z in zs]
out["normal"] = {"z": zs, "upper": [f(tail) for tail, _ in normal_values], "density": [f(density) for _, density in normal_values]}

ga, gx, gl, gu = [], [], [], []
for a in [0.001, 0.1, 0.5, 1.0, 2.5, 10.0, 37.3, 100.0, 1000.0]:
    for r in [0.01, 0.3, 0.9, 1.0, 1.1, 2.0, 5.0]:
        x = a * r
        p = gamma_p(D(a), D(x))
        q = 1 - p
        if p < Decimal("1e-290") or q < Decimal("1e-60"):
            continue
        ga.append(a); gx.append(x); gl.append(f(p)); gu.append(f(q))
for a, x in [(1e5, 9e4), (1e5, 99000.0), (1e5, 100000.0), (1e5, 100500.0), (1e5, 101000.0), (2.5, 60.0), (10.0, 80.0), (0.5, 30.0)]:
    p = gamma_p(D(a), D(x))
    q = 1 - p
    if p < Decimal("1e-290") or q < Decimal("1e-60"):
        continue
    ga.append(a); gx.append(x); gl.append(f(p)); gu.append(f(q))
out["gamma"] = {"a": ga, "x": gx, "lower": gl, "upper": gu}

# Large shapes, at x = a + z sqrt(a) from far in one tail to far in the other. The series for P
# needs tens of sqrt(a) terms here, which is why the library switches to an asymptotic expansion
# for a >= 1e5; shapes just below that, and x just beyond its reach of a / 10, are included too.
la, lx, ll, lu = [], [], [], []
large = [(a, a + z * a ** 0.5) for a in [99999.0, 1e5, 1e6, 1e7, 1e8] for z in [-30.0, -8.0, -2.0, -0.26, 0.0, 0.5, 3.0, 10.0, 33.0]]
large += [(1e5, 1e5 * r) for r in [0.8999, 0.9001, 1.0999, 1.1001]] + [(1e5, 1e5 + d) for d in [-1.0, -1e-9, 1e-9, 1.0]]
for a, x in large:
    p, q = gamma_tails(a, x)
    if min(p, q) < Decimal("1e-290"):
        continue
    la.append(a); lx.append(x); ll.append(f(p)); lu.append(f(q))
out["gammaLargeShape"] = {"a": la, "x": lx, "lower": ll, "upper": lu}

ba, bb, bx, bl, bu = [], [], [], [], []
pairs = [(a, b) for a in [0.05, 0.5, 1.0, 2.5, 10.0, 300.0] for b in [0.05, 0.5, 1.0, 3.5, 20.0, 500.0]] + [(800.0, 1200.0)]
for a, b in pairs:
    for x in [1e-6, 0.01, 0.1, 0.3, 0.5, 0.62, 0.8, 0.999]:
        lower, upper = beta_inc(D(a), D(b), D(x))
        if lower < Decimal("1e-290") or upper < Decimal("1e-290"):
            continue
        if min(lower, upper) < Decimal("1e-60") and (x > 0.5) != (upper < lower):
            continue  # the small tail was obtained by subtraction: not trustworthy
        ba.append(a); bb.append(b); bx.append(x); bl.append(f(lower)); bu.append(f(upper))
out["beta"] = {"a": ba, "b": bb, "x": bx, "lower": bl, "upper": bu}

# Large parameters, from 33 standard deviations below the mean to 33 above: the region the
# library gives to an asymptotic expansion once both parameters reach 1e4 (pairs just below
# that are included). The points are the mean plus a multiple of 2^-40.
#   betaLargeExact: a + b is a power of two, so the points are exact, (a + b) x is formed
#       without rounding and the library's result can be held to rounding error;
#   betaLargeRounded: decimal parameters, where that product is rounded and the result is
#       only as good as the function is well-conditioned.
def beta_near_mean(pairs):
    cols = {"a": [], "b": [], "x": [], "lower": [], "upper": []}
    for a, b in pairs:
        mean = a / (a + b)
        sd = (mean * (1 - mean) / (a + b + 1)) ** 0.5
        for z in [-33.0, -10.0, -3.0, -1.0, -0.3, -0.01, 0.0, 0.01, 0.3, 1.0, 3.0, 10.0, 33.0]:
            x = mean + round(z * sd * 2.0**40) / 2.0**40
            lower, upper = beta_tails(a, b, x)
            if min(lower, upper) < Decimal("1e-290"):
                continue
            for key, value in zip(cols, (a, b, x, f(lower), f(upper))):
                cols[key].append(value)
    return cols


K = 1024.0
out["betaLargeExact"] = beta_near_mean(
    [(8 * K, 8 * K), (4 * K, 12 * K), (16 * K, 16 * K), (16 * K, 48 * K), (3072 * K, 1024 * K), (2.0**26, 2.0**26), (2.0**25, 3 * 2.0**25), (2.0**30, 2.0**30)]
)
out["betaLargeRounded"] = beta_near_mean([(9999.0, 9999.0), (1e4, 1e4), (1e5, 3e5), (1e4, 1e7), (1e8, 3e8)])

td, tx, tc, ts = [], [], [], []
for df, prec in [(2, 120), (10, 200), (250, 400), (30000, 400), (1000000, 400)]:
    for t in [-60.0, -7.0, -2.2, -0.4, 0.9, 3.0, 12.0]:
        tails = t_tails(df, t, prec)
        if tails is None or min(tails) < Decimal("1e-290"):
            continue
        cdf, sf = tails
        td.append(df); tx.append(t); tc.append(f(cdf)); ts.append(f(sf))
out["studentT"] = {"df": td, "t": tx, "cdf": tc, "sf": ts}

# Densities and probability masses with large parameters, from the defining formulas.
ds, dr, dx, dv = [], [], [], []
for shape, rate, x in [(5000.0, 10.0, 507.0710678118655), (5000.0, 10.0, 480.0), (120.0, 2.0, 3.0), (0.3, 1.0, 1e-4), (2.5, 0.5, 40.0), (1e6, 1.0, 1001234.5)]:
    a, r, xx = D(shape), D(rate), D(x)
    log_density = a * r.ln() + (a - 1) * xx.ln() - r * xx - lgamma(a)
    ds.append(shape); dr.append(rate); dx.append(x); dv.append(f(log_density.exp()))
out["gammaDensity"] = {"shape": ds, "rate": dr, "x": dx, "value": dv}

pr, pk, pv = [], [], []
for rate, k in [(0.2, 2), (37.5, 74), (2500.0, 2100), (1e6, 1001000), (1e6, 990000), (4.2, 0), (4.2, 30)]:
    lam = D(rate)
    log_mass = k * lam.ln() - lam - lgamma(Decimal(k + 1))
    pr.append(rate); pk.append(k); pv.append(f(log_mass.exp()))
out["poissonMass"] = {"rate": pr, "k": pk, "value": pv}

bn, bp, bk, bv = [], [], [], []
for n, p, k in [(12, 0.5, 4), (40, 0.07, 0), (40, 0.07, 9), (1000, 0.9, 872), (1000, 0.9, 1000), (250000, 0.2, 48600), (250000, 0.2, 50000)]:
    pp = D(p)
    log_mass = lgamma(Decimal(n + 1)) - lgamma(Decimal(k + 1)) - lgamma(Decimal(n - k + 1)) + k * pp.ln() + (n - k) * (1 - pp).ln()
    bn.append(n); bp.append(p); bk.append(k); bv.append(f(log_mass.exp()))
out["binomialMass"] = {"size": bn, "prob": bp, "k": bk, "value": bv}

# The building blocks of the saddle-point formulas, and ln B.
ns = [0.5, 1.0, 2.5, 5.0, 11.9, 12.0, 15.0, 100.0, 1e6]
out["stirlingError"] = {
    "n": ns,
    "value": [f(lgamma(D(n) + 1) - (D(n) + Decimal("0.5")) * D(n).ln() + D(n) - ln_sqrt_2pi()) for n in ns],
}
dv = [(1.0, 1.0000001), (5.0, 5.5), (100.0, 99.9), (3.0, 30.0), (1e6, 1000001.0), (0.5, 4.5), (2.0, 0.001), (0.001, 0.001000000001), (7.0, 20.9), (7.0, 21.1)]
out["deviance"] = {
    "x": [x for x, _ in dv],
    "m": [m for _, m in dv],
    "value": [f(D(x) * (D(x) / D(m)).ln() + D(m) - D(x)) for x, m in dv],
}
lb = [(0.5, 0.5), (1.0, 7.0), (2.5, 3.5), (10.0, 25.0), (0.001, 2.0), (14.0, 15.9), (14.0, 16.1), (1000.0, 1000.0), (1e6, 3.0), (1e10, 1e10), (0.3, 1e8)]
out["logBeta"] = {
    "a": [a for a, _ in lb],
    "b": [b for _, b in lb],
    "value": [f(lgamma(D(a)) + lgamma(D(b)) - lgamma(D(a) + D(b))) for a, b in lb],
}

# One line per array keeps the file compact and still diffable.
lines = []
for key, value in out.items():
    if isinstance(value, dict):
        inner = ",\n".join('    %s: %s' % (json.dumps(k), json.dumps(v)) for k, v in value.items())
        lines.append('  %s: {\n%s\n  }' % (json.dumps(key), inner))
    else:
        lines.append('  %s: %s' % (json.dumps(key), json.dumps(value)))
print("{\n" + ",\n".join(lines) + "\n}")
