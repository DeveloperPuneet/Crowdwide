"""Exact arithmetic and simple algebra (no eval; AST whitelist, Fractions)."""
from __future__ import annotations

import ast
import math
import re
from dataclasses import dataclass, field
from fractions import Fraction


class CalcError(ValueError):
    pass


@dataclass
class MathResult:
    text: str
    value: object = None
    steps: list[str] = field(default_factory=list)


MAX_POWER_DIGITS = 5000

WORD_OPS = [
    (r"\bto the power of\b", "**"), (r"\braised to\b", "**"), (r"\bmultiplied by\b", "*"),
    (r"\bdivided by\b", "/"), (r"\bover\b", "/"), (r"\bplus\b", "+"), (r"\bminus\b", "-"),
    (r"\btimes\b", "*"), (r"\bmod(?:ulo)?\b", "%"), (r"\bsquared\b", "**2"), (r"\bcubed\b", "**3"),
    (r"\bx\b(?=\s*\d)", "*"), (r"×", "*"), (r"÷", "/"), (r"\^", "**"),
]
NUMBER_WORDS = {
    "zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
    "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "twenty": 20,
    "thirty": 30, "forty": 40, "fifty": 50, "hundred": 100, "thousand": 1000,
}


def fmt(value) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, Fraction):
        if value.denominator == 1:
            return str(value.numerator)
        dec = float(value)
        return f"{value.numerator}/{value.denominator} (≈ {dec:.10g})"
    return str(value)


def _check_size(x: Fraction) -> None:
    if abs(x.numerator).bit_length() > 20000:
        raise CalcError("number too large")


def _pow(a: Fraction, b: Fraction) -> Fraction:
    if b.denominator != 1:
        # exact only when the root is exact
        root = _exact_root(a, b)
        if root is None:
            raise CalcError("result is irrational; I only give exact answers")
        return root
    n = b.numerator
    if abs(n) > 10000 or (abs(a.numerator).bit_length() * abs(n)) > 60000:
        raise CalcError("exponent too large")
    if a == 0 and n < 0:
        raise CalcError("division by zero")
    return a ** n


def _exact_root(a: Fraction, p: Fraction):
    if a < 0:
        return None
    num = round(float(a.numerator) ** (1 / p.denominator))
    den = round(float(a.denominator) ** (1 / p.denominator))
    for cand_n in (num - 1, num, num + 1):
        for cand_d in (den - 1, den, den + 1):
            if cand_d > 0 and cand_n >= 0 and Fraction(cand_n, cand_d) ** p.denominator == a:
                return Fraction(cand_n, cand_d) ** p.numerator
    return None


def _sqrt(x: Fraction) -> Fraction:
    r = _exact_root(x, Fraction(1, 2))
    if r is None:
        raise CalcError("the square root is irrational; I only give exact answers")
    return r


def _fact(x: Fraction) -> Fraction:
    if x.denominator != 1 or x < 0 or x > 2000:
        raise CalcError("factorial needs a whole number between 0 and 2000")
    return Fraction(math.factorial(int(x)))


FUNCS = {
    "sqrt": _sqrt,
    "abs": abs,
    "fact": _fact,
    "factorial": _fact,
}
FUNCS2 = {
    "gcd": lambda a, b: Fraction(math.gcd(int(a), int(b))),
    "lcm": lambda a, b: Fraction(math.lcm(int(a), int(b))),
}


def evaluate(node, variables: dict | None = None) -> Fraction:
    variables = variables or {}
    if isinstance(node, ast.Expression):
        return evaluate(node.body, variables)
    if isinstance(node, ast.Constant):
        if isinstance(node.value, bool) or not isinstance(node.value, (int, float)):
            raise CalcError("unsupported value")
        return Fraction(str(node.value))
    if isinstance(node, ast.Name):
        if node.id in variables:
            return variables[node.id]
        if node.id == "pi" or node.id == "e":
            raise CalcError(f"'{node.id}' is irrational; I only give exact answers")
        raise CalcError(f"unknown name '{node.id}'")
    if isinstance(node, ast.UnaryOp):
        v = evaluate(node.operand, variables)
        if isinstance(node.op, ast.USub):
            return -v
        if isinstance(node.op, ast.UAdd):
            return v
        raise CalcError("unsupported operator")
    if isinstance(node, ast.BinOp):
        a, b = evaluate(node.left, variables), evaluate(node.right, variables)
        op = node.op
        if isinstance(op, ast.Add):
            r = a + b
        elif isinstance(op, ast.Sub):
            r = a - b
        elif isinstance(op, ast.Mult):
            r = a * b
        elif isinstance(op, ast.Div):
            if b == 0:
                raise CalcError("division by zero is undefined")
            r = a / b
        elif isinstance(op, ast.FloorDiv):
            if b == 0:
                raise CalcError("division by zero is undefined")
            r = Fraction(math.floor(a / b))
        elif isinstance(op, ast.Mod):
            if b == 0:
                raise CalcError("modulo by zero is undefined")
            r = a - b * math.floor(a / b)
        elif isinstance(op, ast.Pow):
            r = _pow(a, b)
        else:
            raise CalcError("unsupported operator")
        _check_size(r)
        return r
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
        name = node.func.id
        args = [evaluate(a, variables) for a in node.args]
        if name in FUNCS and len(args) == 1:
            return FUNCS[name](args[0])
        if name in FUNCS2 and len(args) == 2:
            return FUNCS2[name](*args)
        raise CalcError(f"unknown function '{name}'")
    raise CalcError("unsupported expression")


def parse_expr(text: str) -> ast.Expression:
    text = text.strip().rstrip("?.= ")
    text = re.sub(r"(\d),(\d{3})", r"\1\2", text)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*%\s*of\s*", r"(\1/100)*", text)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*%", r"(\1/100)", text)
    text = text.lower()
    text = re.sub(r"\bsquare root of\s*(\(?[\d.]+\)?)", r"sqrt(\1)", text)
    text = re.sub(r"\bfactorial of\s*(\d+)", r"fact(\1)", text)
    text = re.sub(r"\b(\d+)\s*!", r"fact(\1)", text)
    for pattern, repl in WORD_OPS:
        text = re.sub(pattern, f" {repl} ", text)
    for word, num in NUMBER_WORDS.items():
        text = re.sub(rf"\b{word}\b", str(num), text)
    text = re.sub(r"(\d)\s*([a-z])\b(?!\()", r"\1*\2", text)  # 2x -> 2*x
    text = re.sub(r"(\d|\))\s*\(", r"\1*(", text)
    try:
        return ast.parse(text, mode="eval")
    except SyntaxError as exc:
        raise CalcError("I could not read that as arithmetic") from exc


def _looks_mathy(text: str) -> bool:
    return bool(re.search(r"\d", text)) and bool(
        re.search(r"[-+*/^%×÷()!]|\b(plus|minus|times|divided|over|multiplied|squared|cubed|power|mod|modulo|sqrt|root|factorial|percent|of|gcd|lcm|prime|factori[sz]e|solve|calculate|compute|evaluate|greater|less|bigger|smaller|equal)\b", text, re.I)
    )


def is_prime(n: int) -> bool:
    if n < 2:
        return False
    if n < 4:
        return True
    if n % 2 == 0:
        return False
    i = 3
    while i * i <= n:
        if n % i == 0:
            return False
        i += 2
    return True


def factorize(n: int) -> dict[int, int]:
    out: dict[int, int] = {}
    d = 2
    while d * d <= n:
        while n % d == 0:
            out[d] = out.get(d, 0) + 1
            n //= d
        d += 1 if d == 2 else 2
    if n > 1:
        out[n] = out.get(n, 0) + 1
    return out


def solve_linear(lhs: str, rhs: str, var: str = "x") -> MathResult:
    left, right = parse_expr(lhs), parse_expr(rhs)

    def f(value: Fraction) -> Fraction:
        return evaluate(left, {var: value}) - evaluate(right, {var: value})

    f0, f1, f2 = f(Fraction(0)), f(Fraction(1)), f(Fraction(2))
    slope = f1 - f0
    if f2 - f1 != slope:
        raise CalcError("I can only solve linear equations in one unknown")
    if slope == 0:
        if f0 == 0:
            return MathResult(f"every value of {var} satisfies this equation", None)
        return MathResult("no value satisfies this equation", None)
    x = -f0 / slope
    check = f(x)
    assert check == 0
    steps = [
        f"Collect terms: ({fmt(slope)})·{var} + ({fmt(f0)}) = 0",
        f"{var} = {fmt(-f0)} / {fmt(slope)} = {fmt(x)}",
        f"Check by substitution: left − right = {fmt(check)}",
    ]
    return MathResult(f"{var} = {fmt(x)}", x, steps)


def try_math(question: str) -> MathResult | None:
    """Return a result if the text is a math question, else None.  Raises CalcError
    when it is clearly math but cannot be answered exactly."""
    q = question.strip()
    low = q.lower().rstrip("?. ")
    low = re.sub(r"(?<!\d)!+$", "", low).strip()
    if not _looks_mathy(low):
        return None
    low = re.sub(r"^(please\s+)?(what\s+is|what's|whats|calculate|compute|evaluate|find|tell me|how much is|how much|solve)\s+", "", low).strip()
    is_solve = bool(re.match(r"^(solve)\b", q.lower()))

    m = re.match(r"^is\s+(\d+)\s+(?:a\s+)?prime(?:\s+number)?$", low)
    if m:
        n = int(m.group(1))
        if is_prime(n):
            return MathResult(f"Yes, {n} is prime.", True, [f"No integer from 2 to {int(math.isqrt(n))} divides {n}."])
        fac = factorize(n) if n > 1 else {}
        parts = " × ".join(f"{p}^{e}" if e > 1 else str(p) for p, e in fac.items())
        return MathResult(f"No, {n} is not prime.", False, [f"{n} = {parts}" if fac else f"{n} < 2"])
    m = re.match(r"^(?:prime )?factori[sz]e\s+(\d+)$|^prime factors of\s+(\d+)$", low)
    if m:
        n = int(m.group(1) or m.group(2))
        fac = factorize(n)
        parts = " × ".join(f"{p}^{e}" if e > 1 else str(p) for p, e in fac.items())
        return MathResult(f"{n} = {parts}", fac)
    m = re.match(r"^(?:is\s+)?(.+?)\s+(greater than|more than|bigger than|larger than|less than|smaller than|fewer than|equal to|the same as)\s+(.+)$", low)
    if m and re.search(r"\d", m.group(1)) and re.search(r"\d", m.group(3)):
        a = evaluate(parse_expr(m.group(1)))
        b = evaluate(parse_expr(m.group(3)))
        rel = m.group(2)
        if rel in ("greater than", "more than", "bigger than", "larger than"):
            ok = a > b
        elif rel in ("less than", "smaller than", "fewer than"):
            ok = a < b
        else:
            ok = a == b
        return MathResult(
            f"{'Yes' if ok else 'No'}: {fmt(a)} is {'' if ok else 'not '}{rel} {fmt(b)}.", ok,
            [f"{m.group(1)} = {fmt(a)}", f"{m.group(3)} = {fmt(b)}"],
        )
    m = re.match(r"^(?:the\s+)?(gcd|lcm|greatest common (?:divisor|factor)|least common multiple)\s+of\s+(\d+)\s+and\s+(\d+)$", low)
    if m:
        kind = "gcd" if m.group(1).startswith(("gcd", "greatest")) else "lcm"
        a, b = int(m.group(2)), int(m.group(3))
        r = math.gcd(a, b) if kind == "gcd" else math.lcm(a, b)
        return MathResult(f"The {kind} of {a} and {b} is {r}.", r)

    if "=" in low and re.search(r"[a-z]", low.replace("sqrt", "").replace("fact", "")):
        lhs, _, rhs = low.partition("=")
        var = next(iter(re.findall(r"\b([a-z])\b|\d([a-z])\b", lhs + rhs)), None)
        name = (var[0] or var[1]) if var else "x"
        return solve_linear(lhs, rhs, name)
    if is_solve:
        raise CalcError("I can only solve linear equations like 2x + 3 = 11")

    if not re.search(r"\d", low):
        return None
    cleaned = re.sub(r"\b(what|is|equal|equals|the|answer|result|in|total|value|please)\b", " ", low)
    last_error = None
    for candidate in (low, cleaned):
        try:
            value = evaluate(parse_expr(candidate))
        except CalcError as exc:
            if "could not read" in str(exc) or "unknown name" in str(exc):
                last_error = exc
                continue
            raise
        return MathResult(fmt(value), value, [])
    return None
