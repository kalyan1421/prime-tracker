/**
 * What a loan has drawn, what is left to draw, and what is owed — worked out from its
 * funded draws instead of a balance someone typed in.
 *
 * Why (client meeting, 16 Dec 2026): POW Leander's project header read "Loan $501,117
 * outstanding". That figure was a hand-typed `currentBalance` equal to principal minus
 * the six funded draws — the amount LEFT TO DRAW — while about $1.91M was actually owed.
 * It also never moved when a draw was funded.
 *
 * Rules:
 * - drawn      = sum of FUNDED draws (approved amount, else requested amount), or null
 *                when the loan has no funded draw — a loan not drawn through the tracker
 *                (a permanent loan, a bridge) has no draw history to go on.
 * - leftToDraw = principal − drawn, never below 0; null when drawn is null.
 * - owed       = drawn when there is one; otherwise the typed currentBalance, falling back
 *                to principal — the header's old rule, kept for loans without draws.
 */
export interface LoanFigures {
  drawnAmount: number | null;
  leftToDraw: number | null;
  owedAmount: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function loanFigures(loan: {
  principalAmt?: unknown;
  currentBalance?: unknown;
  drawRequests?: Array<{ status: string; amount?: unknown; approvedAmount?: unknown }>;
}): LoanFigures {
  const funded = (loan.drawRequests ?? []).filter((d) => d.status === 'FUNDED');
  const principal = loan.principalAmt == null ? null : Number(loan.principalAmt);

  if (funded.length === 0) {
    const owed = loan.currentBalance != null ? Number(loan.currentBalance) : (principal ?? 0);
    return { drawnAmount: null, leftToDraw: null, owedAmount: r2(owed) };
  }

  const drawn = r2(funded.reduce((s, d) => s + Number(d.approvedAmount ?? d.amount ?? 0), 0));
  const left = principal == null ? null : r2(Math.max(principal - drawn, 0));
  return { drawnAmount: drawn, leftToDraw: left, owedAmount: drawn };
}

/** A decrypted loan with its figures added. Needs `drawRequests` included on the row. */
export function withLoanFigures<T extends Record<string, any>>(loan: T): T & LoanFigures {
  return { ...loan, ...loanFigures(loan) };
}
