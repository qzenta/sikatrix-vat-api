import { z } from 'zod';

// Transaction Types
export enum TransactionType {
  TAXABLE_SALE = 'TAXABLE_SALE',
  EXEMPT_SALE = 'EXEMPT_SALE',
  TAXABLE_PURCHASE = 'TAXABLE_PURCHASE',
  EXEMPT_PURCHASE = 'EXEMPT_PURCHASE',
  IMPORT = 'IMPORT',
  EXPORT = 'EXPORT',
  CAPITAL_ASSET = 'CAPITAL_ASSET',
  ADJUSTMENT = 'ADJUSTMENT',
  BAD_DEBT = 'BAD_DEBT',
  VAT_RECOVERY = 'VAT_RECOVERY'
}

// Zod Schemas
export const TransactionSchema = z.object({
  id: z.string().uuid(),
  type: z.nativeEnum(TransactionType),
  date: z.coerce.date(),
  description: z.string().min(1).max(500),
  amount: z.number().positive(),
  vatRate: z.enum(['0%', '15%', 'exempt']),
  vatAmount: z.number().nonnegative(),
  notes: z.string().optional()
});

export const VATPeriodSchema = z.object({
  periodStart: z.coerce.date(),
  periodEnd: z.coerce.date(),
  transactions: z.array(TransactionSchema),
  taxableSupplies: z.number().nonnegative(),
  taxableSuppliesVAT: z.number().nonnegative(),
  exemptSupplies: z.number().nonnegative(),
  taxableAcquisitions: z.number().nonnegative(),
  taxableAcquisitionsVAT: z.number().nonnegative(),
  exemptAcquisitions: z.number().nonnegative(),
  imports: z.number().nonnegative(),
  importsVAT: z.number().nonnegative(),
  exports: z.number().nonnegative(),
  exportsVAT: z.number().nonnegative()
});

export const VATCalculationSchema = z.object({
  period: z.string(),
  totalSupplies: z.number(),
  totalSuppliesVAT: z.number(),
  totalAcquisitions: z.number(),
  totalAcquisitionsVAT: z.number(),
  totalImports: z.number(),
  totalImportsVAT: z.number(),
  totalExports: z.number(),
  totalExportsVAT: z.number(),
  exemptSupplies: z.number(),
  exemptAcquisitions: z.number(),
  capitalGoods: z.number(),
  capitalGoodsVAT: z.number(),
  badDebtAllowance: z.number(),
  vatRecoveryAdjustment: z.number(),
  vatPayable: z.number(),
  vatRecoverable: z.number(),
  netVAT: z.number()
});

// Field numbers follow SARS GEN-ELEC-04-G01 "Guide to completing the Value-Added
// Tax (VAT201) Return", revision 11, effective 12 May 2025. See docs/VAT201-FIELD-MAP.md.
// Fields 5-11 (accommodation, change in use) and 21-38 (diesel) are not modelled yet
// and are always 0 / omitted.
const money = z.number();
export const VAT201FieldSetSchema = z.object({
  field1: money.describe('Standard rate (excluding capital goods and/or services and accommodation), VAT inclusive'),
  field1A: money.describe('Standard rate (only capital goods and/or services), VAT inclusive'),
  field2: money.describe('Zero rate (excluding goods exported)'),
  field2A: money.describe('Zero rate (only exported goods)'),
  field3: money.describe('Exempt and non-supplies'),
  field4: money.describe('Output tax on field 1'),
  field4A: money.describe('Output tax on field 1A'),
  field5: money.describe('Supply of accommodation exceeding 28 days (not modelled)'),
  field6: money.describe('60% of field 5 (not modelled)'),
  field7: money.describe('Accommodation not exceeding 28 days (not modelled)'),
  field8: money.describe('Field 6 + field 7 (not modelled)'),
  field9: money.describe('Output tax on field 8 (not modelled)'),
  field10: money.describe('Change in use and export of second-hand goods (not modelled)'),
  field11: money.describe('Output tax on field 10 (not modelled)'),
  field12: money.describe('Other and imported services (not modelled)'),
  field13: money.describe('Total output tax (4 + 4A + 9 + 11 + 12)'),
  field14: money.describe('Capital goods and/or services supplied to you'),
  field14A: money.describe('Capital goods imported by you'),
  field15: money.describe('Other goods and/or services supplied to you (not capital goods)'),
  field15A: money.describe('Other goods imported by you (not capital goods)'),
  field16: money.describe('Change in use (not modelled)'),
  field17: money.describe('Bad debts'),
  field18: money.describe('Other'),
  field19: money.describe('Total input tax (14 + 14A + 15 + 15A + 16 + 17 + 18)'),
  field20: money.describe('VAT payable / refundable (field 13 - field 19); negative means a refund')
});

export const ValidateRequestSchema = z.object({
  // SARS tax period YYYYMM (with vatCategory), or legacy calendar quarter YYYY-QN.
  period: z.string().regex(/^(\d{4}(0[1-9]|1[0-2])|\d{4}-Q[1-4])$/),
  vatCategory: z.enum(['A', 'B', 'C', 'D', 'E']).optional(),
  transactions: z.array(TransactionSchema),
  x402PaymentHandle: z.string().optional()
});

export const CalculateRequestSchema = z.object({
  period: z.string(),
  vatPeriod: VATPeriodSchema,
  x402PaymentHandle: z.string().optional()
});

export const PrepareRequestSchema = z.object({
  period: z.string(),
  calculation: VATCalculationSchema,
  x402PaymentHandle: z.string().optional()
});

export const ResponseSchema = z.object({
  success: z.boolean(),
  data: z.record(z.unknown()).optional(),
  errors: z.array(z.string()).optional(),
  warnings: z.array(z.string()).optional(),
  x402PaymentStatus: z.enum(['pending', 'success', 'failed']).optional(),
  timestamp: z.date()
});

// Types
export type Transaction = z.infer<typeof TransactionSchema>;
export type VATPeriod = z.infer<typeof VATPeriodSchema>;
export type VATCalculation = z.infer<typeof VATCalculationSchema>;
export type VAT201FieldSet = z.infer<typeof VAT201FieldSetSchema>;
export type ValidateRequest = z.infer<typeof ValidateRequestSchema>;
export type CalculateRequest = z.infer<typeof CalculateRequestSchema>;
export type PrepareRequest = z.infer<typeof PrepareRequestSchema>;
export type Response = z.infer<typeof ResponseSchema>;
