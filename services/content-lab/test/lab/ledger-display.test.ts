import { describe, expect, it } from "vitest";
import { calibrationSentence, hiddenPredictorLine, ledgerText, verdictOf } from "@/modules/lab/ledger/display";

describe("ledger display (M03-S14, GladOS 06 §5.7)", () => {
  it("n 4 says not enough yet", () => {
    expect(ledgerText("67%", 4)).toBe("not enough yet");
  });
  it("n 9 shows the value at chance until n 20", () => {
    expect(ledgerText("67%", 9)).toBe("67% (n 9, at chance until n 20)");
    expect(calibrationSentence("Above your normal", 6, 9)).toBe("When your pick said Above your normal, it landed there 6 of 9 times (n 9, at chance until n 20)");
  });
  it("n 20 shows the value plainly", () => {
    expect(ledgerText("67%", 20)).toBe("67% (n 20)");
  });
  it("the hidden predictor line", () => {
    expect(hiddenPredictorLine("24-hour forecast", 7)).toBe("Hidden: 24-hour forecast has 7 graded posts. It shows once it beats your normal on 20.");
  });
  it("verdicts need 20 graded posts", () => {
    expect(verdictOf(19, 0.1, 0.3)).toBe("not_enough");
    expect(verdictOf(20, 0.1, 0.3)).toBe("beats");
    expect(verdictOf(20, -0.1, 0.3)).toBe("at_chance");
    expect(verdictOf(20, -0.3, -0.1)).toBe("worse");
  });
});
