import { loanFigures } from './loan-figures';

/**
 * POW Leander, as it stood on 16 Dec 2026: one South Star Bank construction loan of
 * $2,414,546.75 with six funded draws, and a typed currentBalance of $501,117 — which the
 * project header showed as "outstanding" although it was the amount LEFT TO DRAW.
 */
const LEANDER_DRAWS = [691320.87, 135108.68, 298785.54, 284010.76, 158719.83, 345484.07]
  .map((amount) => ({ status: 'FUNDED', amount: String(amount), approvedAmount: null }));

describe('loanFigures', () => {
  it('works POW Leander out from its draws: ~$1.91M owed, $501,117 left to draw', () => {
    const f = loanFigures({ principalAmt: 2414546.75, currentBalance: 501117, drawRequests: LEANDER_DRAWS });
    expect(f.drawnAmount).toBe(1913429.75);
    expect(f.owedAmount).toBe(1913429.75);
    expect(f.leftToDraw).toBe(501117);
  });

  it('counts only FUNDED draws, using the approved amount when there is one', () => {
    const f = loanFigures({
      principalAmt: 1000,
      drawRequests: [
        { status: 'FUNDED', amount: 300, approvedAmount: 250 },
        { status: 'APPROVED', amount: 400 },
        { status: 'DRAFT', amount: 100 },
        { status: 'REJECTED', amount: 100 },
      ],
    });
    expect(f).toEqual({ drawnAmount: 250, leftToDraw: 750, owedAmount: 250 });
  });

  it('keeps the old rule for a loan with no funded draw: typed balance, else principal', () => {
    expect(loanFigures({ principalAmt: 500000, currentBalance: 420000, drawRequests: [] }))
      .toEqual({ drawnAmount: null, leftToDraw: null, owedAmount: 420000 });
    expect(loanFigures({ principalAmt: 500000 }))
      .toEqual({ drawnAmount: null, leftToDraw: null, owedAmount: 500000 });
  });

  it('never shows a negative amount left when draws exceed the principal', () => {
    const f = loanFigures({ principalAmt: 100, drawRequests: [{ status: 'FUNDED', amount: 120 }] });
    expect(f.leftToDraw).toBe(0);
  });
});
