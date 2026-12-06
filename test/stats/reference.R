# Regenerates reference.json: values of distribution functions computed by R, which the
# tests in this folder compare against. Run with:  Rscript reference.R > reference.json
# (The checked-in file was produced by R 4.6.2.) Nothing here is needed to run the tests.

num <- function(x) {
  s <- sprintf("%.17g", x)
  stopifnot(all(is.finite(x)))
  paste0("[", paste(s, collapse = ", "), "]")
}

entries <- character(0)
add <- function(family, params, xs, cdf, sf, density, ps, quantile) {
  entries[[length(entries) + 1]] <<- paste0(
    "    {\"family\": \"", family, "\", \"params\": ", num(params),
    ",\n      \"x\": ", num(xs), ",\n      \"cdf\": ", num(cdf), ",\n      \"sf\": ", num(sf),
    ",\n      \"density\": ", num(density), ",\n      \"p\": ", num(ps), ",\n      \"quantile\": ", num(quantile), "}"
  )
}

ps <- c(1e-12, 1e-6, 0.001, 0.025, 0.2, 0.5, 0.7, 0.9, 0.99, 0.999999)

for (par in list(c(0, 1), c(27.3, 5.1), c(-4, 0.02))) {
  xs <- par[1] + par[2] * c(-9, -4, -1.5, -0.3, 0, 0.7, 2, 5, 8.5)
  add("normal", par, xs, pnorm(xs, par[1], par[2]), pnorm(xs, par[1], par[2], lower.tail = FALSE), dnorm(xs, par[1], par[2]), ps, qnorm(ps, par[1], par[2]))
}
for (par in list(c(0, 1), c(3.2, 0.45), c(-1, 1.7))) {
  xs <- exp(par[1] + par[2] * c(-8, -3, -1, 0, 0.4, 1.5, 4, 8))
  add("lognormal", par, xs, plnorm(xs, par[1], par[2]), plnorm(xs, par[1], par[2], lower.tail = FALSE), dlnorm(xs, par[1], par[2]), ps, qlnorm(ps, par[1], par[2]))
}
for (rate in c(1, 0.037, 12.5)) {
  xs <- c(1e-9, 0.01, 0.3, 1, 2.5, 10, 40) / rate
  add("exponential", rate, xs, pexp(xs, rate), pexp(xs, rate, lower.tail = FALSE), dexp(xs, rate), ps, qexp(ps, rate))
}
for (par in list(c(0.3, 1), c(1, 2), c(2.5, 0.5), c(9, 3), c(120, 2), c(5000, 10))) {
  m <- par[1] / par[2]; s <- sqrt(par[1]) / par[2]
  xs <- c(m * 1e-4, m * 0.05, pmax(m - 3 * s, m * 0.2), m - 0.5 * s, m, m + s, m + 3 * s, m + 8 * s)
  xs <- xs[xs > 0]
  add("gamma", par, xs, pgamma(xs, par[1], par[2]), pgamma(xs, par[1], par[2], lower.tail = FALSE), dgamma(xs, par[1], par[2]), ps, qgamma(ps, par[1], par[2]))
}
for (par in list(c(0.5, 0.5), c(1, 3), c(2.5, 6), c(0.4, 5), c(30, 12), c(800, 1200))) {
  xs <- c(1e-8, 0.002, 0.1, 0.3, 0.5, 0.62, 0.9, 0.9995)
  add("beta", par, xs, pbeta(xs, par[1], par[2]), pbeta(xs, par[1], par[2], lower.tail = FALSE), dbeta(xs, par[1], par[2]), ps, qbeta(ps, par[1], par[2]))
}
for (par in list(c(0.7, 2), c(1, 1), c(1.8, 30), c(12, 0.5))) {
  xs <- par[2] * c(1e-6, 0.05, 0.4, 0.9, 1, 1.3, 2.2, 4)
  add("weibull", par, xs, pweibull(xs, par[1], par[2]), pweibull(xs, par[1], par[2], lower.tail = FALSE), dweibull(xs, par[1], par[2]), ps, qweibull(ps, par[1], par[2]))
}
for (par in list(c(0, 1), c(5, 0.3))) {
  xs <- par[1] + par[2] * c(-40, -8, -1, 0, 0.5, 3, 12, 38)
  add("logistic", par, xs, plogis(xs, par[1], par[2]), plogis(xs, par[1], par[2], lower.tail = FALSE), dlogis(xs, par[1], par[2]), ps, qlogis(ps, par[1], par[2]))
}
for (df in c(0.5, 1, 2, 3.7, 10, 30, 250, 1e6)) {
  xs <- c(-60, -7, -2.2, -0.4, 0, 0.9, 3, 12, 150)
  add("studentT", df, xs, pt(xs, df), pt(xs, df, lower.tail = FALSE), dt(xs, df), ps, qt(ps, df))
}
for (rate in c(0.2, 1, 4.2, 37.5, 2500, 1e6)) {
  xs <- unique(pmax(0, round(rate + sqrt(rate) * c(-8, -4, -2, -0.5, 0, 1, 3, 6, 9))))
  add("poisson", rate, xs, ppois(xs, rate), ppois(xs, rate, lower.tail = FALSE), dpois(xs, rate), ps, qpois(ps, rate))
}
for (par in list(c(1, 0.3), c(12, 0.5), c(40, 0.07), c(1000, 0.9), c(250000, 0.2))) {
  m <- par[1] * par[2]; s <- sqrt(m * (1 - par[2]))
  xs <- unique(pmin(par[1], pmax(0, round(m + s * c(-7, -3, -1, 0, 1, 2.5, 5, 8)))))
  add("binomial", par, xs, pbinom(xs, par[1], par[2]), pbinom(xs, par[1], par[2], lower.tail = FALSE), dbinom(xs, par[1], par[2]), ps, qbinom(ps, par[1], par[2]))
}
for (par in list(c(1, 0.3), c(2.5, 0.2), c(0.4, 0.05), c(60, 0.8), c(900, 0.01))) {
  m <- par[1] * (1 - par[2]) / par[2]; s <- sqrt(m / par[2])
  xs <- unique(pmax(0, round(m + s * c(-5, -2, -1, 0, 1, 3, 6, 10))))
  add("negativeBinomial", par, xs, pnbinom(xs, par[1], par[2]), pnbinom(xs, par[1], par[2], lower.tail = FALSE), dnbinom(xs, par[1], par[2]), ps, qnbinom(ps, par[1], par[2]))
}
for (prob in c(0.9, 0.3, 0.004)) {
  xs <- unique(round(c(0, 1, 2, 5, 1 / prob, 4 / prob, 12 / prob)))
  add("geometric", prob, xs, pgeom(xs, prob), pgeom(xs, prob, lower.tail = FALSE), dgeom(xs, prob), ps, qgeom(ps, prob))
}

# Special functions on their own.
z <- c(-37, -20, -10, -6, -3, -1, -0.5, 0, 0.3, 1, 2.5, 5, 8)
qp <- c(1e-300, 1e-100, 1e-20, 1e-10, 1e-5, 0.001, 0.025, 0.1, 0.3, 0.5, 0.7, 0.9, 0.975, 0.999, 1 - 1e-10)
ga <- c(); gx <- c()
for (a in c(1e-3, 0.1, 0.5, 1, 2.5, 10, 37.3, 100, 1000, 1e5, 1e7)) for (r in c(0.01, 0.3, 0.9, 1, 1.1, 2, 5)) { ga <- c(ga, a); gx <- c(gx, a * r) }
keep <- pgamma(gx, ga) > 1e-290 & pgamma(gx, ga, lower.tail = FALSE) > 1e-290
ga <- ga[keep]; gx <- gx[keep]
ba <- c(); bb <- c(); bx <- c()
for (a in c(0.05, 0.5, 1, 2.5, 10, 300, 1e5)) for (b in c(0.05, 0.5, 1, 3.5, 20, 500, 2e5)) for (x in c(1e-6, 0.01, 0.3, 0.5, 0.8, 0.999)) { ba <- c(ba, a); bb <- c(bb, b); bx <- c(bx, x) }
keep <- pbeta(bx, ba, bb) > 1e-290 & pbeta(bx, ba, bb, lower.tail = FALSE) > 1e-290
ba <- ba[keep]; bb <- bb[keep]; bx <- bx[keep]

cat("{\n")
cat("  \"generator\": \"", R.version.string, "\",\n", sep = "")
cat("  \"normal\": {\"z\": ", num(z), ",\n    \"cdf\": ", num(pnorm(z)), ",\n    \"sf\": ", num(pnorm(z, lower.tail = FALSE)), ",\n    \"p\": ", num(qp), ",\n    \"quantile\": ", num(qnorm(qp)), "},\n", sep = "")
cat("  \"gamma\": {\"a\": ", num(ga), ",\n    \"x\": ", num(gx), ",\n    \"lower\": ", num(pgamma(gx, ga)), ",\n    \"upper\": ", num(pgamma(gx, ga, lower.tail = FALSE)), "},\n", sep = "")
cat("  \"beta\": {\"a\": ", num(ba), ",\n    \"b\": ", num(bb), ",\n    \"x\": ", num(bx), ",\n    \"lower\": ", num(pbeta(bx, ba, bb)), ",\n    \"upper\": ", num(pbeta(bx, ba, bb, lower.tail = FALSE)), "},\n", sep = "")
cat("  \"distributions\": [\n", paste(entries, collapse = ",\n"), "\n  ]\n}\n", sep = "")
