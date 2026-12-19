import { describe, it, expect } from 'vitest';
import { VATCalculator, periodBoundary, validateTransactionSet } from './calculator';
import { TransactionType, type Transaction, type VATCalculation } from '../domain/models';

const calculator = new VATCalculator();

let txCounter = 0;
function makeTx(overrides: Partial<Transaction> & Pick<Transaction, 'type' | 'amount' | 'vatAmount'>): Transaction {
  txCounter += 1;
  return {
    id: `00000000-0000-0000-0000-${String(txCounter).padStart(12, '0')}`,
    date: new Date('2026-08-14T00:00:00Z'),
    description: 'Test transaction',
    vatRate: '15%',
    ...overrides
  };
}

function makeCalculation(overrides: Partial<VATCalculation> = {}): VATCalculation {
  return {
    period: '2026-Q3',
    totalSupplies: 0,
    totalSuppliesVAT: 0,
    totalAcquisitions: 0,
    totalAcquisitionsVAT: 0,
    totalImports: 0,
    totalImportsVAT: 0,
    totalExports: 0,
    totalExportsVAT: 0,
    exemptSupplies: 0,
    exemptAcquisitions: 0,
    capitalGoods: 0,
    capitalGoodsVAT: 0,
    badDebtAllowance: 0,
    vatRecoveryAdjustment: 0,
    vatPayable: 0,
    vatRecoverable: 0,
    netVAT: 0,
    ...overrides
  };
}

describe('VATCalculator.classifyTransaction', () => {
  it('classifies a taxable sale as taxable_supplies', () => {
    const result = calculator.classifyTransaction(
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 1000, vatAmount: 150 })
    );
    expect(result.category).toBe('taxable_supplies');
    expect(result.baseAmount.toNumber()).toBe(1000);
    expect(result.vatAmount.toNumber()).toBe(150);
  });

  it('classifies an exempt sale as exempt_supplies', () => {
    const result = calculator.classifyTransaction(
      makeTx({ type: TransactionType.EXEMPT_SALE, amount: 2000, vatAmount: 0, vatRate: 'exempt' })
    );
    expect(result.category).toBe('exempt_supplies');
  });

  it('classifies an exempt purchase as exempt_acquisitions', () => {
    const result = calculator.classifyTransaction(
      makeTx({ type: TransactionType.EXEMPT_PURCHASE, amount: 500, vatAmount: 0, vatRate: 'exempt' })
    );
    expect(result.category).toBe('exempt_acquisitions');
  });

  it('classifies a capital asset purchase as capital_goods', () => {
    const result = calculator.classifyTransaction(
      makeTx({ type: TransactionType.CAPITAL_ASSET, amount: 50000, vatAmount: 7500 })
    );
    expect(result.category).toBe('capital_goods');
  });

  it('classifies bad debt as bad_debt_allowance', () => {
    const result = calculator.classifyTransaction(
      makeTx({ type: TransactionType.BAD_DEBT, amount: 1000, vatAmount: 150 })
    );
    expect(result.category).toBe('bad_debt_allowance');
  });

  it('classifies an unrecognised/adjustment type as adjustments', () => {
    const result = calculator.classifyTransaction(
      makeTx({ type: TransactionType.ADJUSTMENT, amount: 100, vatAmount: 15 })
    );
    expect(result.category).toBe('adjustments');
  });
});

describe('VATCalculator.calculateVATPosition — core cases', () => {
  it('computes a simple output-vs-input VAT position', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 1000, vatAmount: 150 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 500, vatAmount: 75 })
    ]);

    expect(result.totalSupplies).toBe(1000);
    expect(result.totalSuppliesVAT).toBe(150);
    expect(result.totalAcquisitions).toBe(500);
    expect(result.totalAcquisitionsVAT).toBe(75);
    expect(result.netVAT).toBe(75);
  });

  it('returns an all-zero position for an empty transaction list', () => {
    const result = calculator.calculateVATPosition([]);
    expect(result.totalSupplies).toBe(0);
    expect(result.totalAcquisitions).toBe(0);
    expect(result.netVAT).toBe(0);
    expect(result.vatPayable).toBe(0);
    expect(result.vatRecoverable).toBe(0);
  });

  it('produces a refund position when input VAT exceeds output VAT', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 1000, vatAmount: 150 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 10000, vatAmount: 1500 })
    ]);

    expect(result.vatPayable).toBe(150);
    expect(result.vatRecoverable).toBe(1500);
    expect(result.netVAT).toBe(-1350);
  });
});

describe('VATCalculator.calculateVATPosition — previously-dropped categories (regression coverage)', () => {
  it('includes capital asset input VAT in vatRecoverable and netVAT', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 10000, vatAmount: 1500 }),
      makeTx({ type: TransactionType.CAPITAL_ASSET, amount: 50000, vatAmount: 7500 })
    ]);

    expect(result.capitalGoods).toBe(50000);
    expect(result.capitalGoodsVAT).toBe(7500);
    expect(result.vatRecoverable).toBe(7500);
    expect(result.netVAT).toBe(1500 - 7500);
  });

  it('reduces vatPayable by bad debt allowance', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 10000, vatAmount: 1500 }),
      makeTx({ type: TransactionType.BAD_DEBT, amount: 2000, vatAmount: 300 })
    ]);

    expect(result.badDebtAllowance).toBe(300);
    expect(result.vatPayable).toBe(1200);
    expect(result.netVAT).toBe(1200);
  });

  it('folds a VAT_RECOVERY adjustment into vatRecoverable', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 10000, vatAmount: 1500 }),
      makeTx({ type: TransactionType.VAT_RECOVERY, amount: 1000, vatAmount: 150 })
    ]);

    expect(result.vatRecoveryAdjustment).toBe(150);
    expect(result.vatRecoverable).toBe(150);
    expect(result.netVAT).toBe(1350);
  });

  it('tracks exempt supplies and acquisitions separately without touching taxable totals or netVAT', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 10000, vatAmount: 1500 }),
      makeTx({ type: TransactionType.EXEMPT_SALE, amount: 3000, vatAmount: 0, vatRate: 'exempt' }),
      makeTx({ type: TransactionType.EXEMPT_PURCHASE, amount: 800, vatAmount: 0, vatRate: 'exempt' })
    ]);

    expect(result.exemptSupplies).toBe(3000);
    expect(result.exemptAcquisitions).toBe(800);
    expect(result.totalSupplies).toBe(10000);
    expect(result.netVAT).toBe(1500);
  });
});

describe('VATCalculator.calculateVATPosition — cent rounding (regression coverage)', () => {
  it('rounds the input VAT sum to cents before subtracting, matching filed-return rounding order', () => {
    // golden case steelbuild-africa-202606: raw input VAT sums to 62108.475
    // (20625 acquisitions + 41483.475 imports). Filed return rounds that sum
    // to 62108.48 THEN subtracts from output VAT — netVAT must come from
    // (65217.39 - 62108.48) = 3108.91, not from the unrounded
    // (65217.39 - 62108.475) = 3108.915.
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 434782.61, vatAmount: 65217.39 }),
      makeTx({ type: TransactionType.IMPORT, amount: 276556.50, vatAmount: 41483.475 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 6500.00, vatAmount: 975.00 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 131000.00, vatAmount: 19650.00 })
    ]);

    expect(result.vatPayable).toBe(65217.39);
    expect(result.vatRecoverable).toBe(62108.48);
    expect(result.netVAT).toBe(3108.91);
  });

  it('golden case steelbuild-africa-202606: matches the SARS-filed VAT201 exactly', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, date: new Date('2026-05-31'), description: 'PG METALS PTY LTD - JS0098', amount: 434782.61, vatAmount: 65217.39 }),
      makeTx({ type: TransactionType.IMPORT, date: new Date('2026-05-22'), description: 'GIANT INTERNATIONAL TRADING CO., LIMITED - GI26042201', amount: 276556.50, vatAmount: 41483.475 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, date: new Date('2026-06-23'), description: 'ACB FREIGHT - INV0008419', amount: 6500.00, vatAmount: 975.00 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, date: new Date('2026-05-25'), description: 'ACB FREIGHT - INV0008161', amount: 131000.00, vatAmount: 19650.00 })
    ]);

    // Filed VAT201, tax period 202606, filedVAT201Ref b97c-121-0a17-4a26-a09w-d5980eb532db
    expect(result.vatPayable).toBe(65217.39); // field4/13: output VAT
    expect(result.vatRecoverable).toBe(62108.48); // field15/19: input VAT
    expect(result.netVAT).toBe(3108.91); // field20: net VAT payable
  });

  it('does not round when the input VAT sum already lands exactly on a cent', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 1000, vatAmount: 150 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 500, vatAmount: 75 })
    ]);

    expect(result.vatRecoverable).toBe(75);
    expect(result.netVAT).toBe(75);
  });
});

describe('VATCalculator.calculateVATPosition — exports (zero-rated)', () => {
  it('never charges VAT on exports even if a caller mistakenly sends a non-zero vatAmount', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.EXPORT, amount: 5000, vatAmount: 750, vatRate: '15%' })
    ]);

    expect(result.totalExports).toBe(5000);
    expect(result.totalExportsVAT).toBe(0);
    expect(result.netVAT).toBe(0);
  });
});

describe('VATCalculator.calculateVATPosition — rounding and precision', () => {
  it('holds cent-level precision across many small transactions without float drift', () => {
    const transactions: Transaction[] = [];
    for (let i = 0; i < 100; i++) {
      transactions.push(
        makeTx({ type: TransactionType.TAXABLE_SALE, amount: 10.1, vatAmount: 1.515 })
      );
    }
    const result = calculator.calculateVATPosition(transactions);

    expect(result.totalSupplies).toBeCloseTo(1010, 8);
    expect(result.totalSuppliesVAT).toBeCloseTo(151.5, 8);
  });

  it('handles a large volume of mixed transactions without losing precision', () => {
    const transactions: Transaction[] = [];
    for (let i = 0; i < 50; i++) {
      transactions.push(makeTx({ type: TransactionType.TAXABLE_SALE, amount: 333.33, vatAmount: 49.9995 }));
      transactions.push(makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 111.11, vatAmount: 16.6665 }));
    }
    const result = calculator.calculateVATPosition(transactions);

    expect(result.totalSupplies).toBeCloseTo(50 * 333.33, 6);
    expect(result.totalAcquisitions).toBeCloseTo(50 * 111.11, 6);
  });
});

describe('VATCalculator.mapToVAT201 (SARS GEN-ELEC-04-G01 rev 11 field numbers)', () => {
  it('maps a full calculation to the real SARS VAT201 field numbers', () => {
    const calculation = makeCalculation({
      totalSupplies: 10000,
      totalSuppliesVAT: 1500,
      totalAcquisitions: 5000,
      totalAcquisitionsVAT: 750,
      totalImports: 2000,
      totalImportsVAT: 300,
      totalExports: 1000,
      exemptSupplies: 400,
      capitalGoods: 20000,
      capitalGoodsVAT: 3000,
      badDebtAllowance: 50,
      vatRecoveryAdjustment: 25,
      vatPayable: 1450,
      vatRecoverable: 4075,
      netVAT: -2625
    });

    const f = calculator.mapToVAT201(calculation);

    expect(f.field1).toBe(11500); // VAT-inclusive standard-rated supplies
    expect(f.field1A).toBe(0);
    expect(f.field2).toBe(0);
    expect(f.field2A).toBe(1000); // exported goods
    expect(f.field3).toBe(400); // exempt
    expect(f.field4).toBe(1500);
    expect(f.field13).toBe(1500); // total output tax, bad debts NOT netted here
    expect(f.field14).toBe(3000); // capital goods supplied to you
    expect(f.field14A).toBe(0);
    expect(f.field15).toBe(750); // other goods and services
    expect(f.field15A).toBe(300); // other goods imported
    expect(f.field17).toBe(50); // bad debts claimed as input tax
    expect(f.field18).toBe(25); // other
    expect(f.field19).toBe(4125);
    expect(f.field20).toBe(-2625); // agrees with engine netVAT
    for (const k of ['field5', 'field6', 'field7', 'field8', 'field9', 'field10', 'field11', 'field12', 'field16'] as const) {
      expect(f[k]).toBe(0);
    }
    expect(Object.keys(f).some((k) => k.startsWith('box'))).toBe(false);
  });

  it('golden case steelbuild-africa-202606: fields 1, 4, 13, 15, 15A, 19 and 20 match the filed return', () => {
    const result = calculator.calculateVATPosition([
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 434782.61, vatAmount: 65217.39 }),
      makeTx({ type: TransactionType.IMPORT, amount: 276556.50, vatAmount: 41483.475 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 6500.00, vatAmount: 975.00 }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 131000.00, vatAmount: 19650.00 })
    ]);
    const f = calculator.mapToVAT201(result);
    expect(f.field1).toBe(500000);
    expect(f.field4).toBe(65217.39);
    expect(f.field13).toBe(65217.39);
    expect(f.field15).toBe(20625);
    expect(f.field15A).toBe(41483.48);
    expect(f.field19).toBe(62108.48);
    expect(f.field20).toBe(3108.91);
    const checks = calculator.checkVAT201Fields(f, result);
    expect(checks.errors).toHaveLength(0);
    expect(checks.warnings.some((w) => w.includes('customs code'))).toBe(true);
  });
});

describe('VATCalculator.checkVAT201Fields', () => {
  const base = () => calculator.mapToVAT201(makeCalculation({ totalSupplies: 1000, totalSuppliesVAT: 150, vatPayable: 150, netVAT: 150 }));

  it('passes a clean standard-rated return with no errors or warnings', () => {
    const checks = calculator.checkVAT201Fields(base());
    expect(checks.errors).toHaveLength(0);
    expect(checks.warnings).toHaveLength(0);
  });

  it('flags field 4 that is not 15/115 of field 1', () => {
    const f = { ...base(), field4: 100, field13: 100, field20: 100 };
    const checks = calculator.checkVAT201Fields(f);
    expect(checks.errors).toHaveLength(0);
    expect(checks.warnings.some((w) => w.startsWith('Field 4 '))).toBe(true);
  });

  it('flags broken totals in fields 13, 19 and 20', () => {
    const f = { ...base(), field13: 999, field19: 5, field20: 1 };
    const checks = calculator.checkVAT201Fields(f);
    expect(checks.errors.some((e) => e.startsWith('Field 13'))).toBe(true);
    expect(checks.errors.some((e) => e.startsWith('Field 19'))).toBe(true);
    expect(checks.errors.some((e) => e.startsWith('Field 20'))).toBe(true);
  });

  it('flags field 20 that disagrees with the engine net VAT', () => {
    const calc = makeCalculation({ totalSupplies: 1000, totalSuppliesVAT: 150, netVAT: 140 });
    const checks = calculator.checkVAT201Fields(calculator.mapToVAT201(calc), calc);
    expect(checks.errors.some((e) => e.includes('calculated net VAT'))).toBe(true);
  });

  it('warns on refunds, bad debts and exports', () => {
    const f = calculator.mapToVAT201(makeCalculation({ totalExports: 5000, totalAcquisitionsVAT: 300, badDebtAllowance: 20, netVAT: -320 }));
    const checks = calculator.checkVAT201Fields(f);
    expect(checks.warnings.some((w) => w.includes('refund'))).toBe(true);
    expect(checks.warnings.some((w) => w.includes('invoice basis'))).toBe(true);
    expect(checks.warnings.some((w) => w.includes('2A'))).toBe(true);
  });
});

describe('VATCalculator.validateCompliance', () => {
  it('passes a normal, moderate VAT calculation with no warnings', () => {
    const calculation = makeCalculation({
      totalSupplies: 10000,
      totalSuppliesVAT: 1500,
      totalAcquisitions: 5000,
      totalAcquisitionsVAT: 750,
      vatPayable: 1500,
      vatRecoverable: 750,
      netVAT: 750
    });

    const result = calculator.validateCompliance(calculation);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
  });

  it('flags NaN/Infinity results as a hard error', () => {
    const calculation = makeCalculation({ netVAT: NaN });
    const result = calculator.validateCompliance(calculation);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('Invalid VAT calculation result');
  });

  it('treats a large net VAT payable as a warning, not a blocking error', () => {
    const calculation = makeCalculation({
      totalSupplies: 400000,
      totalSuppliesVAT: 60000,
      totalAcquisitions: 100,
      totalAcquisitionsVAT: 15,
      vatPayable: 60000,
      vatRecoverable: 15,
      netVAT: 59985
    });

    const result = calculator.validateCompliance(calculation);
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.warnings.some(w => w.includes('R50,000'))).toBe(true);
  });

  it('treats a large VAT refund as a warning, not an error', () => {
    const calculation = makeCalculation({
      totalSupplies: 1000,
      totalSuppliesVAT: 150,
      totalAcquisitions: 500000,
      totalAcquisitionsVAT: 75000,
      vatPayable: 150,
      vatRecoverable: 75000,
      netVAT: -74850
    });

    const result = calculator.validateCompliance(calculation);
    expect(result.valid).toBe(true);
    expect(result.warnings.some(w => w.toLowerCase().includes('refund'))).toBe(true);
  });

  it('does not warn on a moderate refund under the R50,000 threshold', () => {
    const calculation = makeCalculation({
      totalSupplies: 1000,
      totalSuppliesVAT: 150,
      totalAcquisitions: 5000,
      totalAcquisitionsVAT: 750,
      vatPayable: 150,
      vatRecoverable: 750,
      netVAT: -600
    });

    const result = calculator.validateCompliance(calculation);
    expect(result.valid).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });
});

describe('VATCalculator — end-to-end realistic period', () => {
  it('correctly nets a mixed real-world VAT period (sales, purchases, imports, exports, capital asset, bad debt, exempt)', () => {
    const transactions: Transaction[] = [
      makeTx({ type: TransactionType.TAXABLE_SALE, amount: 200000, vatAmount: 30000, description: 'Q3 sales' }),
      makeTx({ type: TransactionType.TAXABLE_PURCHASE, amount: 80000, vatAmount: 12000, description: 'Stock purchases' }),
      makeTx({ type: TransactionType.IMPORT, amount: 15000, vatAmount: 2250, description: 'Imported equipment components' }),
      makeTx({ type: TransactionType.EXPORT, amount: 40000, vatAmount: 0, vatRate: '0%', description: 'Export sale' }),
      makeTx({ type: TransactionType.CAPITAL_ASSET, amount: 60000, vatAmount: 9000, description: 'New delivery vehicle' }),
      makeTx({ type: TransactionType.BAD_DEBT, amount: 5000, vatAmount: 750, description: 'Written-off invoice, client liquidated' }),
      makeTx({ type: TransactionType.EXEMPT_SALE, amount: 10000, vatAmount: 0, vatRate: 'exempt', description: 'Exempt financial service' })
    ];

    const result = calculator.calculateVATPosition(transactions);

    expect(result.vatPayable).toBe(29250);
    expect(result.vatRecoverable).toBe(23250);
    expect(result.netVAT).toBe(6000);

    const vat201 = calculator.mapToVAT201(result);
    expect(vat201.field1).toBe(230000);
    expect(vat201.field2A).toBe(40000);
    expect(vat201.field3).toBe(10000);
    expect(vat201.field13).toBe(30000);
    expect(vat201.field14).toBe(9000);
    expect(vat201.field15).toBe(12000);
    expect(vat201.field15A).toBe(2250);
    expect(vat201.field17).toBe(750);
    expect(vat201.field19).toBe(24000);
    expect(vat201.field20).toBe(6000);
    expect(calculator.checkVAT201Fields(vat201, result).errors).toHaveLength(0);

    const compliance = calculator.validateCompliance(result);
    expect(compliance.valid).toBe(true);
    expect(compliance.warnings).toHaveLength(0);
  });
});

describe('periodBoundary', () => {
  it('computes correct boundaries for each quarter', () => {
    expect(periodBoundary('2026-Q1')).toEqual({
      start: new Date(Date.UTC(2026, 0, 1)),
      end: new Date(Date.UTC(2026, 3, 1))
    });
    expect(periodBoundary('2026-Q2')).toEqual({
      start: new Date(Date.UTC(2026, 3, 1)),
      end: new Date(Date.UTC(2026, 6, 1))
    });
    expect(periodBoundary('2026-Q3')).toEqual({
      start: new Date(Date.UTC(2026, 6, 1)),
      end: new Date(Date.UTC(2026, 9, 1))
    });
    expect(periodBoundary('2026-Q4')).toEqual({
      start: new Date(Date.UTC(2026, 9, 1)),
      end: new Date(Date.UTC(2027, 0, 1)) // rolls into next year correctly
    });
  });

  it('throws a clear error for a malformed period string', () => {
    expect(() => periodBoundary('not-a-period')).toThrow(/Invalid period format/);
    expect(() => periodBoundary('2026-Q5')).toThrow(/Invalid period format/);
    expect(() => periodBoundary('26-Q1')).toThrow(/Invalid period format/);
  });
});

describe('periodBoundary — SARS tax periods by VAT category', () => {
  it('Category B 202606 covers 1 May to 30 June 2026 (the Steelbuild golden-case period)', () => {
    expect(periodBoundary('202606', 'B')).toEqual({
      start: new Date(Date.UTC(2026, 4, 1)),
      end: new Date(Date.UTC(2026, 6, 1))
    });
  });
  it('Category A 202601 covers 1 December 2025 to 31 January 2026', () => {
    expect(periodBoundary('202601', 'A')).toEqual({
      start: new Date(Date.UTC(2025, 11, 1)),
      end: new Date(Date.UTC(2026, 1, 1))
    });
  });
  it('Category C is one month, D six months, E twelve months', () => {
    expect(periodBoundary('202611', 'C').start).toEqual(new Date(Date.UTC(2026, 10, 1)));
    expect(periodBoundary('202608', 'D').start).toEqual(new Date(Date.UTC(2026, 2, 1)));
    expect(periodBoundary('202602', 'E').start).toEqual(new Date(Date.UTC(2025, 2, 1)));
  });
  it('rejects a Category A period ending in an even month and B in an odd month', () => {
    expect(() => periodBoundary('202606', 'A')).toThrow(/odd months/);
    expect(() => periodBoundary('202605', 'B')).toThrow(/even months/);
  });
  it('requires a category for a YYYYMM period', () => {
    expect(() => periodBoundary('202606')).toThrow(/VAT category/);
  });
  it('validateTransactionSet flags a transaction outside a Category B period and reports a period/category clash', () => {
    const inside = makeTx({ type: TransactionType.TAXABLE_SALE, amount: 100, vatAmount: 15, date: new Date('2026-05-31T00:00:00Z') });
    const outside = makeTx({ type: TransactionType.TAXABLE_SALE, amount: 100, vatAmount: 15, date: new Date('2026-04-30T00:00:00Z') });
    const issues = validateTransactionSet([inside, outside], '202606', 'B');
    expect(issues).toHaveLength(1);
    expect(issues[0].transactionId).toBe(outside.id);
    const clash = validateTransactionSet([inside], '202606', 'A');
    expect(clash[0].message).toMatch(/odd months/);
  });
});

describe('validateTransactionSet', () => {
  it('returns no issues for a clean, in-period, unique-ID transaction set', () => {
    const transactions: Transaction[] = [
      { id: 'a', type: TransactionType.TAXABLE_SALE, date: new Date('2026-08-01T00:00:00Z'), description: 'x', amount: 100, vatRate: '15%', vatAmount: 15 },
      { id: 'b', type: TransactionType.TAXABLE_SALE, date: new Date('2026-09-15T00:00:00Z'), description: 'y', amount: 200, vatRate: '15%', vatAmount: 30 }
    ];
    const issues = validateTransactionSet(transactions, '2026-Q3');
    expect(issues).toHaveLength(0);
  });

  it('flags a duplicate transaction ID', () => {
    const transactions: Transaction[] = [
      { id: 'dup', type: TransactionType.TAXABLE_SALE, date: new Date('2026-08-01T00:00:00Z'), description: 'x', amount: 100, vatRate: '15%', vatAmount: 15 },
      { id: 'dup', type: TransactionType.TAXABLE_SALE, date: new Date('2026-08-02T00:00:00Z'), description: 'y', amount: 200, vatRate: '15%', vatAmount: 30 }
    ];
    const issues = validateTransactionSet(transactions, '2026-Q3');
    expect(issues.some(i => i.message.includes('Duplicate transaction ID'))).toBe(true);
  });

  it('flags a transaction dated before the stated period', () => {
    const transactions: Transaction[] = [
      { id: 'a', type: TransactionType.TAXABLE_SALE, date: new Date('2026-06-30T23:59:59Z'), description: 'x', amount: 100, vatRate: '15%', vatAmount: 15 }
    ];
    const issues = validateTransactionSet(transactions, '2026-Q3'); // Q3 starts 1 Jul
    expect(issues.some(i => i.message.includes('falls outside stated period'))).toBe(true);
  });

  it('flags a transaction dated after the stated period', () => {
    const transactions: Transaction[] = [
      { id: 'a', type: TransactionType.TAXABLE_SALE, date: new Date('2026-10-01T00:00:00Z'), description: 'x', amount: 100, vatRate: '15%', vatAmount: 15 }
    ];
    const issues = validateTransactionSet(transactions, '2026-Q3'); // Q3 ends before 1 Oct
    expect(issues.some(i => i.message.includes('falls outside stated period'))).toBe(true);
  });

  it('accepts a transaction dated exactly on the period start boundary', () => {
    const transactions: Transaction[] = [
      { id: 'a', type: TransactionType.TAXABLE_SALE, date: new Date('2026-07-01T00:00:00Z'), description: 'x', amount: 100, vatRate: '15%', vatAmount: 15 }
    ];
    const issues = validateTransactionSet(transactions, '2026-Q3');
    expect(issues).toHaveLength(0);
  });

  it('rejects a transaction dated exactly on the period end boundary (exclusive upper bound)', () => {
    const transactions: Transaction[] = [
      { id: 'a', type: TransactionType.TAXABLE_SALE, date: new Date('2026-10-01T00:00:00Z'), description: 'x', amount: 100, vatRate: '15%', vatAmount: 15 }
    ];
    const issues = validateTransactionSet(transactions, '2026-Q3');
    expect(issues.some(i => i.message.includes('falls outside stated period'))).toBe(true);
  });

  it('reports both a duplicate ID and an out-of-period date in the same call when both apply', () => {
    const transactions: Transaction[] = [
      { id: 'dup', type: TransactionType.TAXABLE_SALE, date: new Date('2026-01-01T00:00:00Z'), description: 'x', amount: 100, vatRate: '15%', vatAmount: 15 },
      { id: 'dup', type: TransactionType.TAXABLE_SALE, date: new Date('2026-08-01T00:00:00Z'), description: 'y', amount: 100, vatRate: '15%', vatAmount: 15 }
    ];
    const issues = validateTransactionSet(transactions, '2026-Q3');
    expect(issues.some(i => i.message.includes('Duplicate'))).toBe(true);
    expect(issues.some(i => i.message.includes('falls outside stated period'))).toBe(true);
  });
});
