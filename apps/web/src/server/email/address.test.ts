import { expect, it } from "vitest";
import { countedAddress } from "./address";

it("counts the spellings of one address together", () => {
	for (const spelling of ["Kai@Example.com", " kai+news@example.com ", "kai+2@EXAMPLE.COM"]) {
		expect(countedAddress(spelling)).toBe("kai@example.com");
	}
	expect(countedAddress("k.a.i+x@GoogleMail.com")).toBe("kai@googlemail.com");
	expect(countedAddress("k.ai@gmail.com")).toBe("kai@gmail.com");
});

it("keeps apart what may belong to different people", () => {
	expect(countedAddress("k.ai@example.com")).toBe("k.ai@example.com");
	expect(countedAddress("+kai@example.com")).toBe("+kai@example.com");
	expect(countedAddress("kai@example.org")).not.toBe(countedAddress("kai@example.com"));
});
