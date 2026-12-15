# Recharge Wallet Discount + No-NID Registration Implementation Plan

> **For agentic workers:** executed inline in the session that wrote it (owner said to start). Steps use checkbox syntax.

**Goal:** Wallet pays less on recharge by admin-set rates; registration needs no NID.

**Architecture:** Rules live in `SystemSettings.rechargeRules`, keyed by unique `minAmount`. Pure maths in `orders/recharge.ts` (server) mirrored in the customer app's `core/recharge.dart` for display. Admin app gets a CRUD page.

**Tech Stack:** Express/Mongoose/Zod/Vitest; Flutter.

**Spec:** docs/superpowers/specs/2026-12-15-recharge-discount-design.md

## Global Constraints
- Money is integer poisha; fractions of a poisha are dropped from the discount.
- `per100` is 0 to 50 with at most 2 decimals; `minAmount` is a whole number, 20 to 50000.
- Do not commit, push or release without the owner's yes.

## Review Focus
- Deleting every rule must stay deleted (default must not return).
- Unsorted rules must still pick the highest matching `minAmount`.
- 2.35-style rates must not drift through floating point.
- Wallet balance between discounted and full price must be accepted.
- Old orders with `bonusAmount` must keep their label.

### Task 1: Backend discount maths and debit
- [ ] Tests in `orders/recharge.test.ts`, `orders/order.recharge.test.ts`; see them fail
- [ ] `rechargeDiscountPoisha(amountBdt: number, rules: RechargeRule[]): number`; `createRecharge` debits amount - discount, stores `rechargeAmount` (entered) and `discountAmount`

### Task 2: Backend rule management
- [ ] Tests in `systemSettings/rechargeRules.test.ts`; see them fail
- [ ] `rechargeRulesService.list/add/update/remove`; `GET|POST /admin/recharge-rules`, `PATCH|DELETE /admin/recharge-rules/:minAmount`; `rechargeRules` in public settings

### Task 3: Customer app
- [ ] `rechargeDiscountBdt(int, List<RechargeRule>)` + screen summary; registration reduced to contact/PIN and review steps

### Task 4: Admin app
- [ ] Label for discounted orders; `RechargeRulesScreen` with add/edit/delete, drawer entry

### Task 5: Verify
- [ ] Backend tests, typecheck; `flutter test` and `flutter analyze` in both apps
