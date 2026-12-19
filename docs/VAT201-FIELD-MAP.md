# VAT201 field map

Source: SARS, "Guide to completing the Value-Added Tax (VAT201) Return", GEN-ELEC-04-G01, External Guide, revision 11, effective 12 May 2025.
https://www.sars.gov.za/wp-content/uploads/Ops/Guides/GEN-ELEC-04-G01-Guide-for-completing-the-Value-Added-Tax-VAT201-Declaration-External-Guide.pdf
Read 19 Dec 2026. Check the labels against the PDF before release.

| Field | SARS label | Engine source |
| --- | --- | --- |
| 1 | Standard rate (excluding capital goods and/or services and accommodation), VAT inclusive | TAXABLE_SALE amount + VAT |
| 1A | Standard rate (only capital goods and/or services), VAT inclusive | not modelled, 0 |
| 2 | Zero rate (excluding goods exported) | not modelled, 0 |
| 2A | Zero rate (only exported goods), customs code mandatory | EXPORT amount |
| 3 | Exempt and non-supplies | EXEMPT_SALE amount |
| 4 | Output tax on field 1 (field 1 x 15/115) | TAXABLE_SALE VAT |
| 4A | Output tax on field 1A | 0 |
| 5 to 11 | Accommodation and change in use / second-hand goods exports | not modelled, 0 |
| 12 | Other and imported services | not modelled, 0 |
| 13 | Total output tax: 4 + 4A + 9 + 11 + 12 | computed |
| 14 | Capital goods and/or services supplied to you | CAPITAL_ASSET VAT |
| 14A | Capital goods imported by you, customs code mandatory | not modelled, 0 |
| 15 | Other goods and/or services supplied to you | TAXABLE_PURCHASE VAT |
| 15A | Other goods imported by you, customs code mandatory | IMPORT VAT |
| 16 | Change in use | not modelled, 0 |
| 17 | Bad debts (invoice basis only) | BAD_DEBT VAT |
| 18 | Other (credit notes issued, debit notes received, change of accounting basis) | VAT_RECOVERY VAT |
| 19 | Total input tax: 14 + 14A + 15 + 15A + 16 + 17 + 18 | computed |
| 20 | VAT payable / refundable: 13 - 19 (negative is a refund) | computed, must agree with engine netVAT |

Fields 21 to 38 (diesel refund) are not modelled.

Each field is rounded to cents on its own; totals are summed from the rounded fields.

## Known gaps before this is sold
- Tax periods: the API accepts calendar quarters only (YYYY-QN). SARS VAT periods follow the vendor's category (for example two-monthly or monthly), so the period model needs changing.
- No split between field 2 (zero-rated other) and 2A (exported goods), or 14A/15A (capital vs other imports): new transaction types needed.
- Fields 1A, 5 to 12 and 16 are not modelled.
- ADJUSTMENT transactions are still excluded from all totals.
- Golden cases: 1 of 100.
