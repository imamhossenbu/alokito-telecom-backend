import { describe, it, expect } from "vitest";
import { parseRechargeSms } from "./rechargeSms";

describe("parseRechargeSms", () => {
  it("reads the recharged number from an English recharge-success SMS", () => {
    const r = parseRechargeSms("Recharge of Tk 100 to 01712345678 is successful. TrxID ABC123");
    expect(r).toMatchObject({ phones: ["01712345678"] });
  });

  it("reads the number from a Bangla recharge SMS", () => {
    const r = parseRechargeSms("01812345678 নম্বরে ৫০ টাকা রিচার্জ সফল হয়েছে");
    expect(r).toMatchObject({ phones: ["01812345678"] });
  });

  it("normalizes +880 / 880 numbers to 01XXXXXXXXX", () => {
    expect(parseRechargeSms("Flexiload to +8801912345678 successful")).toMatchObject({ phones: ["01912345678"] });
    expect(parseRechargeSms("Top-up 8801612345678 done successfully")).toMatchObject({ phones: ["01612345678"] });
  });

  it("returns every distinct number in the SMS", () => {
    const r = parseRechargeSms("Recharge successful to 01712345678 from 01512345678. Recharge 01712345678");
    expect(r).toMatchObject({ phones: ["01712345678", "01512345678"] });
  });

  it("ignores a customer payment SMS (no recharge word)", () => {
    expect(parseRechargeSms("You have received Tk 500.00 from 01712345678. TrxID 9ABC Balance Tk 900")).toBeNull();
  });

  it("ignores a failed recharge SMS", () => {
    expect(parseRechargeSms("Recharge to 01712345678 failed. Insufficient balance")).toBeNull();
    expect(parseRechargeSms("01712345678 নম্বরে রিচার্জ ব্যর্থ হয়েছে")).toBeNull();
    expect(parseRechargeSms("Your recharge to 01712345678 was unsuccessful")).toBeNull();
  });

  it("ignores a recharge SMS with no phone number", () => {
    expect(parseRechargeSms("Recharge successful. Your balance is Tk 500")).toBeNull();
  });

  it("ignores incoming-money SMS even when the reference says recharge", () => {
    expect(parseRechargeSms("You have received Tk 500.00 from 01712345678. Ref recharge done. Fee Tk 0.00. TrxID ABC123")).toBeNull();
    expect(parseRechargeSms("Cash In Tk 500.00 from 01712345678 successful. Ref recharge. TrxID ABC124")).toBeNull();
    expect(parseRechargeSms("01712345678 থেকে ৫০০ টাকা রিসিভ করেছেন। রেফ: রিচার্জ সফল")).toBeNull();
  });
});

describe("parseRechargeSms amounts", () => {
  const amounts = (sms: string) => parseRechargeSms(sms)?.amounts;

  it("reads Tk / TK. / BDT / ৳ / Taka amounts, with commas and .00", () => {
    expect(amounts("Recharge of Tk 1,020.00 to 01712345678 is successful")).toEqual([1020]);
    expect(amounts("Recharge TK.500 to 01712345678 successful")).toEqual([500]);
    expect(amounts("BDT 20 recharge to 01712345678 done")).toEqual([20]);
    expect(amounts("৳1020 recharge to 01712345678 successful")).toEqual([1020]);
    expect(amounts("Recharge 300 Taka to 01712345678 successful")).toEqual([300]);
  });

  it("reads Bangla digits and টাকা", () => {
    expect(amounts("01812345678 নম্বরে ১০২০ টাকা রিচার্জ সফল হয়েছে")).toEqual([1020]);
    expect(amounts("01812345678 নম্বরে ৫০ টাকা রিচার্জ সফল হয়েছে")).toEqual([50]);
    expect(amounts("01812345678 নম্বরে রিচার্জ ১০২০ টাকা সফল হয়েছে")).toEqual([1020]);
    expect(amounts("রিচার্জ সফল: ৳১০২০, 01812345678। চার্জ ৳৫, ব্যালেন্স ৳৯০০")).toEqual([1020]);
  });

  it("skips balance, fee and commission amounts", () => {
    expect(
      amounts("Recharge of Tk 1020 to 01712345678 successful. Commission Tk 28.00. Your balance is Tk 5,400.50")
    ).toEqual([1020]);
    expect(amounts("Recharge Tk 100 to 01712345678 done. Fee Tk 0.00 Balance: Tk 900")).toEqual([100]);
  });

  it("does not read the phone number or TrxID as an amount", () => {
    expect(amounts("Recharge to 01712345678 successful. TrxID 9ABC123")).toEqual([]);
  });

  it("keeps fractional amounts as fractions so they never equal a whole-taka order", () => {
    expect(amounts("Recharge of Tk 1020.50 to 01712345678 is successful")).toEqual([1020.5]);
  });
});
