/**
 * Recognises the confirmation SMS an admin's phone gets after the admin
 * recharges a customer's number by hand (retailer SIM, bKash, etc.), and
 * pulls out the recharged number(s).
 *
 * Real operator formats are not known yet, so this is deliberately loose:
 * a recharge word + a success word + a Bangladeshi mobile number, and no
 * failure word.
 */

const RECHARGE_WORDS = /recharge|flexiload|flexi load|top[\s-]?up|রিচার্জ|ফ্লেক্সিলোড/i;
const SUCCESS_WORDS = /success|successful|successfully|done|completed|সফল|সম্পন্ন/i;
const FAILURE_WORDS = /fail|unsuccessful|insufficient|not successful|declined|rejected|ব্যর্থ|অসফল|হয়নি/i;
// Money coming in (customer payment, Cash In) is never our recharge confirmation,
// even when the customer typed "recharge" in the reference.
const INCOMING_MONEY_WORDS = /received|cash in|রিসিভ|ক্যাশ ইন|পেয়েছেন/i;
const PHONE = /(?:\+?880|0)1[3-9]\d{8}/g;

export interface ParsedRechargeSms {
  /** Distinct numbers found, as 01XXXXXXXXX, in order of appearance */
  phones: string[];
}

export function normalizeBdPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  const m = digits.match(/^(?:880|0)?(1[3-9]\d{8})$/);
  return m ? `0${m[1]}` : null;
}

export function parseRechargeSms(content: string): ParsedRechargeSms | null {
  if (!content) return null;
  if (!RECHARGE_WORDS.test(content)) return null;
  if (FAILURE_WORDS.test(content)) return null;
  if (INCOMING_MONEY_WORDS.test(content)) return null;
  if (!SUCCESS_WORDS.test(content)) return null;

  const phones: string[] = [];
  for (const match of content.match(PHONE) || []) {
    const phone = normalizeBdPhone(match);
    if (phone && !phones.includes(phone)) phones.push(phone);
  }
  return phones.length > 0 ? { phones } : null;
}
