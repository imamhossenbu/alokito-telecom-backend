# Recharge wallet discount + registration without NID

Approved by the owner on 2026-12-15.

## Intent
Recharge bonus should lower what the wallet pays, not raise what the number receives. The admin controls the rates. Registration must not need an NID.

## Behaviour
- Number receives exactly the entered amount. Wallet pays amount - discount, exact to the poisha (100 -> 98.00, 55 -> 53.90, 333 -> 326.34 at 2%).
- Rules: `{ minAmount (whole taka), per100 (taka off per 100, up to 2 decimals) }`. The rule with the highest `minAmount` <= amount applies to the whole amount. No matching rule -> no discount.
- Default: one rule, 20+ -> 2. An admin who deletes every rule gets zero discount; the default must not come back.
- Admin app page "রিচার্জ বোনাস": add, edit, delete. Duplicate `minAmount` is rejected.
- The server computes the debit. Rate changes affect new orders only. Refunds return `order.price`, i.e. what was debited.
- SMS auto-complete matches the entered amount (`rechargeAmount`).
- Old orders keep their stored amounts and must still display correctly.
- Registration: name, phone, email, PIN, then OTP. No NID images, number, parents' names, birth date or address. The API still accepts the old fields so installed apps keep working.

## Approaches
1. Tiered rules stored in system settings (picked by the owner): flexible, reuses the settings store.
2. One global percentage: simpler, but no per-amount rates and no add/delete.

## Non-goals
Per-operator rates, per-customer rates, removing NID data of existing customers.

## Release
Backend and both apps ship together; an old customer app shows the old summary until updated.
