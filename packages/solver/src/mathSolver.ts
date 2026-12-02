export interface MathSolveResult {
  solved: true;
  answer: string;
  steps: string[];
  kind: "arithmetic" | "percentage" | "linear" | "quadratic";
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return Number(n.toFixed(6)).toString();
}

/**
 * Evaluates a safe arithmetic expression containing digits, + - * / ^ ( ) and decimals.
 */
function evalArithmetic(expr: string): number | null {
  const cleaned = expr.replace(/\s+/g, "").replace(/\^/g, "**");
  if (!/^[0-9+\-*/().]+$/.test(cleaned)) return null;
  if (/(\*\*){2,}/.test(cleaned)) return null;
  try {
    const fn = new Function(`"use strict"; return (${cleaned});`);
    const val = fn();
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

/**
 * Parses `ax + b` on one side of an equation into `{ a, b }`.
 */
function parseLinearSide(side: string, varName: string): { a: number; b: number } | null {
  const normalized = side.replace(/\s+/g, "").replace(/-/g, "+-");
  const terms = normalized.split("+").filter((t) => t.length > 0);
  let a = 0;
  let b = 0;

  for (const term of terms) {
    if (term.endsWith(varName)) {
      const coeffStr = term.slice(0, -varName.length);
      if (coeffStr === "" || coeffStr === "+") a += 1;
      else if (coeffStr === "-") a -= 1;
      else {
        const c = Number(coeffStr);
        if (!Number.isFinite(c)) return null;
        a += c;
      }
    } else {
      const c = Number(term);
      if (!Number.isFinite(c)) return null;
      b += c;
    }
  }
  return { a, b };
}

/**
 * Deterministic math, percentage, fraction, linear & quadratic equation solver.
 * Works 100% offline with zero LLM API keys, and verifies LLM math answers.
 */
export function solveDeterministicMath(prompt: string): MathSolveResult | null {
  const text = prompt.trim();

  // 1) Percentage: "20% of 150"
  const pctMatch = text.match(/(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/i);
  if (pctMatch?.[1] && pctMatch[2]) {
    const pct = Number(pctMatch[1]);
    const base = Number(pctMatch[2]);
    const ans = (pct / 100) * base;
    return {
      solved: true,
      kind: "percentage",
      answer: formatNumber(ans),
      steps: [`(${pct} / 100) * ${base} = ${formatNumber(ans)}`]
    };
  }

  // 2) Fraction addition/subtraction: "1/2 + 1/3"
  const fracMatch = text.match(/(\d+)\s*\/\s*(\d+)\s*([+-])\s*(\d+)\s*\/\s*(\d+)/);
  if (fracMatch) {
    const n1 = Number(fracMatch[1]);
    const d1 = Number(fracMatch[2]);
    const op = fracMatch[3];
    const n2 = Number(fracMatch[4]);
    const d2 = Number(fracMatch[5]);
    if (d1 !== 0 && d2 !== 0) {
      const num = op === "+" ? n1 * d2 + n2 * d1 : n1 * d2 - n2 * d1;
      const den = d1 * d2;
      const g = gcd(num, den);
      const sNum = num / g;
      const sDen = den / g;
      const answer = sDen === 1 ? String(sNum) : `${sNum}/${sDen}`;
      return {
        solved: true,
        kind: "arithmetic",
        answer,
        steps: [`Common denominator ${den}: ${num}/${den} = ${answer}`]
      };
    }
  }

  // 3) Quadratic equation: "ax^2 + bx + c = 0"
  const quadMatch = text.match(
    /([+-]?\d*)x\^2\s*([+-]\s*\d*x)?\s*([+-]\s*\d+)?\s*=\s*0/i
  );
  if (quadMatch) {
    const aRaw = quadMatch[1] ?? "";
    const a = aRaw === "" || aRaw === "+" ? 1 : aRaw === "-" ? -1 : Number(aRaw);
    const bStr = (quadMatch[2] ?? "").replace(/\s+/g, "").replace(/x$/i, "");
    const b = bStr === "" ? 0 : bStr === "+" ? 1 : bStr === "-" ? -1 : Number(bStr);
    const cStr = (quadMatch[3] ?? "").replace(/\s+/g, "");
    const c = cStr === "" ? 0 : Number(cStr);

    if (Number.isFinite(a) && a !== 0 && Number.isFinite(b) && Number.isFinite(c)) {
      const disc = b * b - 4 * a * c;
      if (disc < 0) return null;
      const sqrtD = Math.sqrt(disc);
      const r1 = (-b + sqrtD) / (2 * a);
      const r2 = (-b - sqrtD) / (2 * a);
      const answer =
        Math.abs(r1 - r2) < 1e-9
          ? `x = ${formatNumber(r1)}`
          : `x = ${formatNumber(r1)}, x = ${formatNumber(r2)}`;
      return {
        solved: true,
        kind: "quadratic",
        answer,
        steps: [`Discriminant = ${formatNumber(disc)}`, answer]
      };
    }
  }

  // 4) Linear equation: e.g. "Solve 2x + 4 = 10" or "5x - 3 = 2x + 9"
  const eqSource = text.replace(/^(solve|find|calculate|what is)\s+/i, "").trim();
  const eqMatch = eqSource.match(/^([0-9+\-*/.\sa-z]+=[0-9+\-*/.\sa-z]+)$/i);
  if (eqMatch?.[1] && !eqMatch[1].includes("^")) {
    const eq = eqMatch[1];
    const varMatch = eq.match(/[a-z]/i);
    if (varMatch) {
      const v = varMatch[0];
      const [lhs, rhs] = eq.split("=");
      if (lhs && rhs) {
        const left = parseLinearSide(lhs, v);
        const right = parseLinearSide(rhs, v);
        if (left && right && left.a !== right.a) {
          const coeff = left.a - right.a;
          const constant = right.b - left.b;
          const val = constant / coeff;
          return {
            solved: true,
            kind: "linear",
            answer: `${v} = ${formatNumber(val)}`,
            steps: [`${formatNumber(coeff)}${v} = ${formatNumber(constant)}`, `${v} = ${formatNumber(val)}`]
          };
        }
      }
    }
  }

  // 5) Pure arithmetic expression: e.g. "Calculate 12 * (3 + 4)"
  const arithMatch = text.match(/(?:calculate|evaluate|simplify|what is)?\s*([0-9+\-*/^().\s]{3,})\s*\??$/i);
  if (arithMatch?.[1] && /[+\-*/^]/.test(arithMatch[1])) {
    const val = evalArithmetic(arithMatch[1]);
    if (val !== null) {
      return {
        solved: true,
        kind: "arithmetic",
        answer: formatNumber(val),
        steps: [`${arithMatch[1].trim()} = ${formatNumber(val)}`]
      };
    }
  }

  return null;
}
