import Decimal from 'decimal.js';
import { Transaction, TransactionType, VATCalculation, VAT201FieldSet } from '../domain/models';

/**
 * Compute the [start, end) date boundary for a SARS filing period string
 * like "2026-Q3". SARS VAT periods are calendar quarters: Q1 = Jan-Mar,
 * Q2 = Apr-Jun, Q3 = Jul-Sep, Q4 = Oct-Dec.
 */
export type VATCategory = 'A' | 'B' | 'C' | 'D' | 'E';

/** Months in one tax period per SARS VAT category ("Tax periods for VAT vendors", sars.gov.za, read 19 Dec 2026). */
const CATEGORY_MONTHS: Record<VATCategory, number> = { A: 2, B: 2, C: 1, D: 6, E: 12 };

/**
 * Compute the [start, end) boundary for a filing period. Two forms are accepted:
 * - "YYYYMM" with a SARS VAT category: the SARS tax period, named by the month it
 *   ends in (e.g. "202606" for a Category B vendor = 1 May to 30 June 2026).
 *   Category A periods end in odd months and Category B in even months; C is monthly;
 *   D (six-monthly) and E (twelve-monthly) end in the month SARS approved for the
 *   vendor, so their end month is not checked here.
 * - "YYYY-QN" (legacy, calendar quarter): kept for existing callers. SARS does not
 *   use calendar quarters as VAT tax periods.
 */
export function periodBoundary(period: string, category?: VATCategory): { start: Date; end: Date } {
  const sars = period.match(/^(\d{4})(0[1-9]|1[0-2])$/);
  if (sars) {
    if (!category) {
      throw new Error(`Tax period "${period}" needs a VAT category (A, B, C, D or E) to know its length`);
    }
    const year = parseInt(sars[1], 10);
    const endMonth = parseInt(sars[2], 10); // 1-12, the month the period ends in
    if (category === 'A' && endMonth % 2 === 0) {
      throw new Error(`Category A tax periods end in odd months; "${period}" ends in an even month`);
    }
    if (category === 'B' && endMonth % 2 === 1) {
      throw new Error(`Category B tax periods end in even months; "${period}" ends in an odd month`);
    }
    const end = new Date(Date.UTC(year, endMonth, 1)); // first day after the period (exclusive)
    const start = new Date(Date.UTC(year, endMonth - CATEGORY_MONTHS[category], 1));
    return { start, end };
  }

  const match = period.match(/^(\d{4})-Q([1-4])$/);
  if (!match) {
    throw new Error(`Invalid period format: "${period}" (expected a SARS tax period YYYYMM with a VAT category, or YYYY-QN)`);
  }
  const year = parseInt(match[1], 10);
  const quarter = parseInt(match[2], 10);
  const startMonth = (quarter - 1) * 3; // 0-indexed: Q1->0(Jan), Q2->3(Apr), Q3->6(Jul), Q4->9(Oct)
  const start = new Date(Date.UTC(year, startMonth, 1));
  const end = new Date(Date.UTC(year, startMonth + 3, 1)); // exclusive upper bound
  return { start, end };
}

export interface TransactionSetIssue {
  transactionId: string;
  message: string;
}

/**
 * Validate a full set of transactions against a stated filing period:
 * flags duplicate transaction IDs and transactions whose date falls
 * outside the stated quarter. This is separate from per-transaction
 * schema validation (Zod) — it's cross-transaction and period-aware,
 * which a per-field schema can't express.
 */
export function validateTransactionSet(transactions: Transaction[], period: string, category?: VATCategory): TransactionSetIssue[] {
  const issues: TransactionSetIssue[] = [];

  const seenIds = new Set<string>();
  for (const tx of transactions) {
    if (seenIds.has(tx.id)) {
      issues.push({ transactionId: tx.id, message: `Duplicate transaction ID "${tx.id}" — each transaction must have a unique ID` });
    }
    seenIds.add(tx.id);
  }

  let boundary: { start: Date; end: Date };
  try {
    boundary = periodBoundary(period, category);
  } catch (err) {
    // A SARS tax period that doesn't fit its category is a real problem with the request.
    if (/^\d{6}$/.test(period)) {
      issues.push({ transactionId: '*', message: (err as Error).message });
      return issues;
    }
    // Malformed period is already caught by the Zod regex upstream of this call
    // in normal API usage; if it somehow gets here, skip the date-range check
    // rather than throwing and losing the duplicate-ID findings above.
    return issues;
  }

  for (const tx of transactions) {
    if (tx.date < boundary.start || tx.date >= boundary.end) {
      issues.push({
        transactionId: tx.id,
        message: `Transaction date ${tx.date.toISOString().split('T')[0]} falls outside stated period ${period}`
      });
    }
  }

  return issues;
}

export class VATCalculator {
  constructor() {
    // Set precision for tax calculations (2 decimal places minimum)
    Decimal.set({ precision: 18, rounding: Decimal.ROUND_HALF_UP });
  }

  /**
   * Classify transaction and extract VAT components
   */
  classifyTransaction(tx: Transaction): {
    baseAmount: Decimal;
    vatAmount: Decimal;
    category: string;
  } {
    const base = new Decimal(tx.amount);
    const vat = new Decimal(tx.vatAmount);

    let category = '';

    switch (tx.type) {
      case TransactionType.TAXABLE_SALE:
        category = 'taxable_supplies';
        break;
      case TransactionType.EXEMPT_SALE:
        category = 'exempt_supplies';
        break;
      case TransactionType.TAXABLE_PURCHASE:
        category = 'taxable_acquisitions';
        break;
      case TransactionType.EXEMPT_PURCHASE:
        category = 'exempt_acquisitions';
        break;
      case TransactionType.IMPORT:
        category = 'imports';
        break;
      case TransactionType.EXPORT:
        category = 'exports';
        break;
      case TransactionType.CAPITAL_ASSET:
        category = 'capital_goods';
        break;
      case TransactionType.BAD_DEBT:
        category = 'bad_debt_allowance';
        break;
      case TransactionType.VAT_RECOVERY:
        category = 'vat_recovery';
        break;
      default:
        category = 'adjustments';
    }

    return { baseAmount: base, vatAmount: vat, category };
  }

  /**
   * Calculate total VAT position from transaction list
   */
  calculateVATPosition(transactions: Transaction[]): VATCalculation {
    const position = {
      totalSupplies: new Decimal(0),
      totalSuppliesVAT: new Decimal(0),
      totalAcquisitions: new Decimal(0),
      totalAcquisitionsVAT: new Decimal(0),
      totalImports: new Decimal(0),
      totalImportsVAT: new Decimal(0),
      totalExports: new Decimal(0),
      totalExportsVAT: new Decimal(0),
      exemptSupplies: new Decimal(0),
      exemptAcquisitions: new Decimal(0),
      capitalGoods: new Decimal(0),
      capitalGoodsVAT: new Decimal(0),
      badDebtAllowance: new Decimal(0),
      vatRecoveryAdjustment: new Decimal(0),
      categories: {} as Record<string, Decimal>
    };

    for (const tx of transactions) {
      const { baseAmount, vatAmount, category } = this.classifyTransaction(tx);

      if (!position.categories[category]) {
        position.categories[category] = new Decimal(0);
      }
      position.categories[category] = position.categories[category].plus(baseAmount);

      switch (category) {
        case 'taxable_supplies':
          position.totalSupplies = position.totalSupplies.plus(baseAmount);
          position.totalSuppliesVAT = position.totalSuppliesVAT.plus(vatAmount);
          break;
        case 'taxable_acquisitions':
          position.totalAcquisitions = position.totalAcquisitions.plus(baseAmount);
          position.totalAcquisitionsVAT = position.totalAcquisitionsVAT.plus(vatAmount);
          break;
        case 'imports':
          position.totalImports = position.totalImports.plus(baseAmount);
          position.totalImportsVAT = position.totalImportsVAT.plus(vatAmount);
          break;
        case 'exports':
          // Exports are zero-rated under SARS VAT201 — base value is reported,
          // but VAT is always 0 regardless of what a caller sends. Don't trust vatAmount here.
          position.totalExports = position.totalExports.plus(baseAmount);
          break;
        case 'exempt_supplies':
          position.exemptSupplies = position.exemptSupplies.plus(baseAmount);
          break;
        case 'exempt_acquisitions':
          position.exemptAcquisitions = position.exemptAcquisitions.plus(baseAmount);
          break;
        case 'capital_goods':
          // Capital asset input VAT is recoverable, same as any other taxable acquisition —
          // previously this was classified but never folded into vatRecoverable, silently
          // dropping legitimate input tax deductions from the net VAT result.
          position.capitalGoods = position.capitalGoods.plus(baseAmount);
          position.capitalGoodsVAT = position.capitalGoodsVAT.plus(vatAmount);
          break;
        case 'bad_debt_allowance':
          // Bad debt relief reduces output tax previously accounted for — treat as a
          // reduction to VAT payable, not silently discarded.
          position.badDebtAllowance = position.badDebtAllowance.plus(vatAmount);
          break;
        case 'vat_recovery':
          position.vatRecoveryAdjustment = position.vatRecoveryAdjustment.plus(vatAmount);
          break;
        // 'adjustments' (default/ADJUSTMENT type) has no defined SARS box mapping yet —
        // intentionally excluded from totals until that mapping is confirmed, but still
        // visible in position.categories for audit/debugging.
      }
    }

    // Output VAT and input VAT are each rounded to cents at the summation step
    // (not per line item) before being subtracted, matching how SARS-filed
    // returns are derived — e.g. an unrounded input VAT sum of 62108.475
    // files as 62108.48, and netVAT is computed from that rounded figure
    // (65217.39 - 62108.48 = 3108.91), not from the unrounded 62108.475
    // (which would give a materially different-looking 3108.915).
    const outputVATRounded = position.totalSuppliesVAT.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const badDebtRounded = position.badDebtAllowance.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const vatPayable = outputVATRounded.minus(badDebtRounded).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    const vatRecoverable = position.totalAcquisitionsVAT
      .plus(position.totalImportsVAT)
      .plus(position.capitalGoodsVAT)
      .plus(position.vatRecoveryAdjustment)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    const netVAT = vatPayable.minus(vatRecoverable).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    return {
      period: new Date().toISOString().split('T')[0],
      totalSupplies: parseFloat(position.totalSupplies.toString()),
      totalSuppliesVAT: parseFloat(position.totalSuppliesVAT.toString()),
      totalAcquisitions: parseFloat(position.totalAcquisitions.toString()),
      totalAcquisitionsVAT: parseFloat(position.totalAcquisitionsVAT.toString()),
      totalImports: parseFloat(position.totalImports.toString()),
      totalImportsVAT: parseFloat(position.totalImportsVAT.toString()),
      totalExports: parseFloat(position.totalExports.toString()),
      totalExportsVAT: 0,
      exemptSupplies: parseFloat(position.exemptSupplies.toString()),
      exemptAcquisitions: parseFloat(position.exemptAcquisitions.toString()),
      capitalGoods: parseFloat(position.capitalGoods.toString()),
      capitalGoodsVAT: parseFloat(position.capitalGoodsVAT.toString()),
      badDebtAllowance: parseFloat(position.badDebtAllowance.toString()),
      vatRecoveryAdjustment: parseFloat(position.vatRecoveryAdjustment.toString()),
      vatPayable: parseFloat(vatPayable.toString()),
      vatRecoverable: parseFloat(vatRecoverable.toString()),
      netVAT: parseFloat(netVAT.toString())
    };
  }

  /**
   * Map calculation to SARS VAT 201 boxes
   */
  mapToVAT201(calculation: VATCalculation): VAT201FieldSet {
    // Field numbers per SARS GEN-ELEC-04-G01 rev 11 (12 May 2025), docs/VAT201-FIELD-MAP.md.
    // Each field is rounded to cents on its own, because each is entered separately on
    // the return; totals (13, 19, 20) are summed from the rounded fields.
    const r = (n: number | Decimal) => new Decimal(n).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    // Transaction amounts are VAT-exclusive; fields 1 and 1A are VAT-inclusive.
    const field1 = r(new Decimal(calculation.totalSupplies).plus(calculation.totalSuppliesVAT));
    const field1A = r(0); // no sale-of-capital-goods transaction type yet
    const field2 = r(0); // zero-rated supplies other than exported goods: not modelled separately
    const field2A = r(calculation.totalExports); // EXPORT is treated as exported goods
    const field3 = r(calculation.exemptSupplies);
    const field4 = r(calculation.totalSuppliesVAT);
    const field4A = r(0);
    const zero = r(0);
    const field13 = field4.plus(field4A).plus(zero).plus(zero).plus(zero);

    const field14 = r(calculation.capitalGoodsVAT ?? 0);
    const field14A = r(0); // IMPORT is treated as other goods (15A); capital imports not modelled
    const field15 = r(calculation.totalAcquisitionsVAT);
    const field15A = r(calculation.totalImportsVAT);
    const field16 = r(0);
    // The engine nets bad debt relief against output tax internally; on the VAT201 it is
    // claimed as input tax in field 17, so field 13 carries the full output tax.
    const field17 = r(calculation.badDebtAllowance);
    const field18 = r(calculation.vatRecoveryAdjustment);
    const field19 = field14.plus(field14A).plus(field15).plus(field15A).plus(field16).plus(field17).plus(field18);
    const field20 = field13.minus(field19);

    const n = (d: Decimal) => parseFloat(d.toFixed(2));
    return {
      field1: n(field1), field1A: n(field1A), field2: n(field2), field2A: n(field2A), field3: n(field3),
      field4: n(field4), field4A: n(field4A),
      field5: 0, field6: 0, field7: 0, field8: 0, field9: 0, field10: 0, field11: 0, field12: 0,
      field13: n(field13),
      field14: n(field14), field14A: n(field14A), field15: n(field15), field15A: n(field15A),
      field16: n(field16), field17: n(field17), field18: n(field18),
      field19: n(field19), field20: n(field20)
    };
  }

  /**
   * Pre-submission checks on a VAT201 field set: the arithmetic SARS applies, plus
   * things a reviewer should look at before the return is filed. Errors mean the
   * field set should not be filed as is; warnings are review points.
   */
  checkVAT201Fields(fields: VAT201FieldSet, calculation?: VATCalculation): { errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];
    const d = (n: number) => new Decimal(n);
    const cents = (a: Decimal, b: Decimal) => a.minus(b).abs().greaterThan(0.01);

    const sum13 = d(fields.field4).plus(fields.field4A).plus(fields.field9).plus(fields.field11).plus(fields.field12);
    if (cents(sum13, d(fields.field13))) errors.push(`Field 13 (${fields.field13}) must equal fields 4 + 4A + 9 + 11 + 12 (${sum13.toFixed(2)})`);
    const sum19 = d(fields.field14).plus(fields.field14A).plus(fields.field15).plus(fields.field15A)
      .plus(fields.field16).plus(fields.field17).plus(fields.field18);
    if (cents(sum19, d(fields.field19))) errors.push(`Field 19 (${fields.field19}) must equal fields 14 + 14A + 15 + 15A + 16 + 17 + 18 (${sum19.toFixed(2)})`);
    const net = d(fields.field13).minus(fields.field19);
    if (cents(net, d(fields.field20))) errors.push(`Field 20 (${fields.field20}) must equal field 13 - field 19 (${net.toFixed(2)})`);

    // SARS derives fields 4 and 4A as the VAT fraction 15/115 of the VAT-inclusive amount.
    const fraction = (x: number) => d(x).times(15).dividedBy(115);
    if (d(fields.field4).minus(fraction(fields.field1)).abs().greaterThan(1)) {
      warnings.push(`Field 4 (${fields.field4}) differs from field 1 x 15/115 (${fraction(fields.field1).toFixed(2)}) by more than R1; check for zero-rated or exempt sales captured as standard-rated`);
    }
    if (d(fields.field4A).minus(fraction(fields.field1A)).abs().greaterThan(1)) {
      warnings.push(`Field 4A (${fields.field4A}) differs from field 1A x 15/115 by more than R1`);
    }
    if (fields.field2A > 0) warnings.push('Field 2A (exported goods) is completed: a customs code is mandatory and export documents must be held');
    if (fields.field14A > 0 || fields.field15A > 0) warnings.push('Field 14A or 15A (imports) is completed: a customs code is mandatory and the customs release documents must be held');
    if (fields.field17 > 0) warnings.push('Field 17 (bad debts) is completed: bad debt relief applies only to vendors on the invoice basis');
    if (fields.field20 < 0) warnings.push('Field 20 is negative: this is a refund claim, which SARS may verify before paying out');

    if (calculation) {
      const engineNet = d(calculation.netVAT);
      if (cents(engineNet, d(fields.field20))) {
        errors.push(`Field 20 (${fields.field20}) does not agree with the calculated net VAT (${calculation.netVAT})`);
      }
    }
    return { errors, warnings };
  }

  /**
   * Validate VAT calculation for SARS compliance.
   * `errors` are genuine problems that should block the calculation from being used.
   * `warnings` are informational — the calculation is valid, but the caller should know.
   */
  validateCompliance(calculation: VATCalculation): { valid: boolean; errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (isNaN(calculation.netVAT) || !isFinite(calculation.netVAT)) {
      errors.push('Invalid VAT calculation result');
    }

    if (calculation.totalSuppliesVAT < 0) {
      errors.push('Output VAT (VAT on supplies) cannot be negative');
    }

    if (calculation.vatRecoverable < 0) {
      errors.push('Recoverable VAT cannot be negative');
    }

    // A large net VAT payable is not itself invalid — this is informational only.
    // Previously this blocked /calculate entirely for any legitimately large VAT bill.
    if (calculation.netVAT > 50000) {
      warnings.push('Net VAT payable exceeds R50,000 — client may want to discuss a payment arrangement with SARS');
    }

    // Net VAT refund (recoverable > payable) is normal and valid, but worth surfacing
    // since large refunds sometimes trigger SARS verification/audit.
    if (calculation.netVAT < 0 && Math.abs(calculation.netVAT) > 50000) {
      warnings.push('Net VAT refund exceeds R50,000 — may be subject to SARS verification before payout');
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings
    };
  }
}
